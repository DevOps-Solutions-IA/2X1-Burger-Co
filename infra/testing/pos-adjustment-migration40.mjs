#!/usr/bin/env node
// No owner-write mode exists. Only a positively identified disposable clone can deploy.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync, statSync, mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { createInterface } from 'node:readline';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OWNER = Object.freeze({ host: '127.0.0.1', port: '55451', database: 'inventory_local_integrated_test', container: '2x1-local-integrated-postgres-1' });
const ENV_FILE = '/home/wundah/.local/state/2x1-local-integrated/db.env';
const MIGRATION = '20261102010000_pos_global_total_adjustment';
const REPORT = '.engineering/reports/pos-global-total-adjustment-2026-11-01/migration40-rehearsal.json';
const NEW_COLUMNS = [['order_tickets', 'manual_charge'], ['order_tickets', 'discount'], ['sales', 'manual_charge']];
const NEW_CHECKS = [['order_tickets', 'order_tickets_adjustment_nonnegative'], ['sales', 'sales_manual_charge_nonnegative']];
const activeChildren = new Set();
let interrupted = false;
function track(child) { activeChildren.add(child); child.once('close', () => activeChildren.delete(child)); return child; }
const SQL40 = `ALTER TABLE "order_tickets"
  ADD COLUMN "manual_charge" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "discount" DECIMAL(12,2) NOT NULL DEFAULT 0;
ALTER TABLE "sales" ADD COLUMN "manual_charge" DECIMAL(12,2) NOT NULL DEFAULT 0;
ALTER TABLE "order_tickets" ADD CONSTRAINT "order_tickets_adjustment_nonnegative"
  CHECK ("manual_charge" >= 0 AND "discount" >= 0 AND ("manual_charge" = 0 OR "discount" = 0));
ALTER TABLE "sales" ADD CONSTRAINT "sales_manual_charge_nonnegative" CHECK ("manual_charge" >= 0);`;
const hash = value => createHash('sha256').update(value).digest('hex');
const requireThat = (condition, code) => { if (!condition) throw new Error(code); };
const canonical = value => JSON.stringify(normalize(value));
function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b), 'en'));
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, normalize(value[k])]));
  return value;
}
const same = (a, b) => canonical(a) === canonical(b);
const qi = value => '"' + value.replaceAll('"', '""') + '"';
const qs = value => "'" + value.replaceAll("'", "''") + "'";

export function validateMigrationSql(sql) {
  const compact = s => s.replace(/--[^\n]*/g, '').replace(/\s+/g, '').trim();
  requireThat(compact(sql) === compact(SQL40), 'MIGRATION_SQL_NOT_EXACTLY_AUTHORIZED');
  return true;
}

function baseEnvironment() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^PG|DATABASE_URL|DIRECT_URL|SHADOW_DATABASE_URL|PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION/.test(k)) delete env[k];
  return env;
}

export function ownerEnvironment(config) {
  requireThat(config.POSTGRES_DB === OWNER.database && config.POSTGRES_USER && config.POSTGRES_PASSWORD, 'OWNER_IDENTITY_INVALID');
  return { ...baseEnvironment(), PGHOST: OWNER.host, PGPORT: OWNER.port, PGDATABASE: OWNER.database, PGUSER: config.POSTGRES_USER, PGPASSWORD: config.POSTGRES_PASSWORD,
    PGAPPNAME: 'migration40-owner-read-only', PGOPTIONS: '-c default_transaction_read_only=on -c statement_timeout=120000 -c lock_timeout=5000 -c timezone=UTC -c datestyle=ISO,YMD -c extra_float_digits=3' };
}

export function guardClone(url, identity, inspect) {
  const u = new URL(url);
  const bindings = inspect.NetworkSettings?.Ports?.['5432/tcp'];
  requireThat(/^codex-m40-rehearsal-[a-f0-9]{8,32}$/.test(identity.name) && identity.database === `m40_${identity.nonce}_test`
    && /^\d+$/.test(identity.port) && !['5432', '55451', '55432', '55433', '55450', '55447'].includes(identity.port)
    && u.protocol === 'postgresql:' && u.hostname === '127.0.0.1' && u.port === identity.port && u.pathname === '/' + identity.database
    && inspect.Id === identity.id && inspect.Name === '/' + identity.name
    && inspect.Config?.Labels?.['inventory.migration40.rehearsal'] === identity.nonce
    && inspect.HostConfig?.NetworkMode === 'bridge' && inspect.Mounts?.length === 0
    && same(inspect.HostConfig?.Tmpfs, { '/var/lib/postgresql/data': 'rw,nosuid,size=512m' })
    && bindings?.length === 1 && bindings[0].HostIp === '127.0.0.1' && bindings[0].HostPort === identity.port, 'CLONE_GUARD_REJECTED');
  return true;
}

export function checkHistory(inventory, rows, attestation) {
  requireThat(rows.length === inventory.length && new Set(rows.map(r => r.name)).size === rows.length, 'MIGRATION_HISTORY_FRONTIER');
  const drift = [];
  for (const expected of inventory) {
    const row = rows.find(r => r.name === expected.name);
    requireThat(row?.finished === true && row.rolledBack === false, 'MIGRATION_HISTORY_UNFINISHED');
    if (row.checksum !== expected.checksum) {
      requireThat(expected.name === '0001_initial' && attestation?.migrationName === expected.name
        && attestation.repositoryChecksum === expected.checksum && attestation.databaseChecksum === row.checksum
        && attestation.classification === 'FILE_ONLY_DRIFT' && attestation.structuralDifferenceCount === 0, 'MIGRATION_HISTORY_UNATTESTED_DRIFT');
      drift.push({ name: expected.name, repositoryChecksum: expected.checksum, databaseChecksum: row.checksum, classification: 'FILE_ONLY_DRIFT', historyRewritten: false });
    }
  }
  requireThat(drift.length === 1, 'MIGRATION_HISTORY_EXPECTED_ONE_INITIAL_DRIFT');
  return drift;
}

export function compareSnapshots(before, after, migrationChecksum) {
  const fail = suffix => 'SNAPSHOT_COMPARE_' + suffix;
  requireThat(same(before.tables, after.tables), fail('HISTORICAL_PAYLOAD_OR_COUNT'));
  requireThat(same(before.sequenceState ?? [], after.sequenceState ?? []), fail('SEQUENCE_STATE'));
  requireThat(same(before.migrations, after.migrations.filter(r => r.name !== MIGRATION)), fail('HISTORICAL_MIGRATION_ROWS'));
  const addedMigration = after.migrations.filter(r => r.name === MIGRATION);
  requireThat(addedMigration.length === 1 && addedMigration[0].checksum === migrationChecksum && addedMigration[0].finished && !addedMigration[0].rolledBack, fail('MIGRATION40'));
  const schema = structuredClone(after.schema);
  const isNew = (row, entries) => row.schema === 'public' && entries.some(([table, name]) => table === row.table && name === row.name);
  const added = schema.columns.filter(c => isNew(c, NEW_COLUMNS));
  requireThat(added.length === 3 && NEW_COLUMNS.every(([table, name]) => added.filter(c => c.table === table && c.name === name).length === 1)
    && added.every(c => c.type === 'numeric(12,2)' && c.notNull && c.default === '0' && c.identity === '' && c.generated === '' && c.collation === null), fail('EXACT_THREE_COLUMNS'));
  const checks = schema.constraints.filter(c => isNew(c, NEW_CHECKS));
  requireThat(checks.length === 2 && NEW_CHECKS.every(([table, name]) => checks.filter(c => c.table === table && c.name === name).length === 1)
    && checks.every(c => c.validated && c.type === 'c'), fail('VALIDATED_CONSTRAINTS'));
  schema.columns = schema.columns.filter(c => !isNew(c, NEW_COLUMNS));
  schema.constraints = schema.constraints.filter(c => !isNew(c, NEW_CHECKS));
  requireThat(same(before.schema, schema), fail('OTHER_SCHEMA_CHANGE'));
  requireThat(after.zeroDefaults.length === 3 && NEW_COLUMNS.every(([table, column]) => after.zeroDefaults.filter(z => z.table === table && z.column === column && z.nonzero === '0').length === 1), fail('NONZERO_OR_NULL_NEW_COLUMN'));
  return { allHistoricalPayloadsUnchanged: true, allHistoricalCountsUnchanged: true, allHistoricalMigrationRowsUnchanged: true, schemaDeltaExactlyThreeColumnsAndTwoChecks: true, allNewConstraintsValidated: true, allNewValuesZero: true, tablesCompared: before.tables.length, newColumns: added, newConstraints: checks };
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 180000, ...options });
  requireThat(result.status === 0, options.code ?? 'SUBPROCESS_FAILED_SANITIZED');
  return result.stdout.trim();
}
const inspect = name => JSON.parse(run('docker', ['inspect', name]))[0];

// A single long-lived transaction supplies every digest AND the pg_dump snapshot.
class ReadOnlySession {
  constructor(env) {
    this.child = track(spawn('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { env, stdio: ['pipe', 'pipe', 'pipe'] }));
    this.pending = null;
    this.closed = false;
    this.child.stderr.resume(); // Never emit raw database errors or payloads.
    this.child.stdin.on('error', () => {});
    createInterface({ input: this.child.stdout }).on('line', line => {
      if (!this.pending) return;
      if (line === this.pending.marker) { const p = this.pending; this.pending = null; clearTimeout(p.timer); p.resolve(p.lines.join('\n')); }
      else this.pending.lines.push(line);
    });
    const failed = () => { this.closed = true; if (this.pending) { clearTimeout(this.pending.timer); this.pending.reject(new Error('READ_ONLY_SQL_FAILED_SANITIZED')); this.pending = null; } };
    this.child.on('error', failed);
    this.child.on('close', failed);
  }
  query(sql) {
    requireThat(!this.pending && !this.closed, 'READ_ONLY_SESSION_NOT_READY');
    const marker = 'm40_' + randomBytes(16).toString('hex');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.child.kill('SIGKILL'); reject(new Error('READ_ONLY_SQL_TIMEOUT')); }, 150000);
      this.pending = { marker, lines: [], resolve, reject, timer };
      this.child.stdin.write(sql + '\n\\echo ' + marker + '\n');
    });
  }
  async json(sql) { return JSON.parse(await this.query(sql)); }
  async begin() {
    await this.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;');
    const id = await this.json(`SELECT json_build_object('database', current_database(), 'readOnly', current_setting('transaction_read_only'), 'superuser', (SELECT rolsuper FROM pg_roles WHERE rolname=current_user), 'bytes', pg_database_size(current_database()));`);
    requireThat(id.readOnly === 'on' && id.superuser && Number(id.bytes) < 512 * 1024 * 1024, 'READ_ONLY_IDENTITY_OR_SIZE');
    this.identity = id;
  }
  async close() {
    if (!this.closed) { try { await this.query('ROLLBACK;'); } finally { this.child.stdin.end('\\q\n'); } }
  }
}

const USER_NS = "n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'";
async function inventory(session) {
  const specs = {
    relations: `SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind, c.relpersistence AS persistence, c.relrowsecurity AS "rowSecurity", c.relforcerowsecurity AS "forceRowSecurity", c.relispartition AS partition, pg_get_expr(c.relpartbound,c.oid) AS "partitionBound", CASE WHEN c.relkind IN ('v','m') THEN pg_get_viewdef(c.oid,true) END AS view FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${USER_NS} AND c.relkind IN ('r','p','v','m','f')`,
    columns: `SELECT n.nspname AS schema, c.relname AS table, a.attname AS name, a.attnum AS ordinal, format_type(a.atttypid,a.atttypmod) AS type, a.attnotnull AS "notNull", pg_get_expr(d.adbin,d.adrelid) AS default, a.attidentity AS identity, a.attgenerated AS generated, CASE WHEN a.attcollation<>0 THEN a.attcollation::regcollation::text END AS collation FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum WHERE ${USER_NS} AND c.relkind IN ('r','p','v','m','f') AND a.attnum>0 AND NOT a.attisdropped`,
    constraints: `SELECT n.nspname AS schema, c.relname AS table, con.conname AS name, con.contype AS type, con.convalidated AS validated, con.condeferrable AS deferrable, con.condeferred AS deferred, pg_get_constraintdef(con.oid,true) AS definition FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${USER_NS}`,
    indexes: `SELECT schemaname AS schema, tablename AS table, indexname AS name, indexdef AS definition FROM pg_indexes WHERE schemaname <> 'information_schema' AND schemaname !~ '^pg_'`,
    enums: `SELECT n.nspname AS schema,t.typname AS name,e.enumlabel AS label,e.enumsortorder AS ordinal FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace JOIN pg_enum e ON e.enumtypid=t.oid WHERE ${USER_NS}`,
    sequences: `SELECT schemaname AS schema, sequencename AS name, data_type AS type, start_value, min_value, max_value, increment_by, cycle, cache_size FROM pg_sequences WHERE schemaname <> 'information_schema' AND schemaname !~ '^pg_'`,
    triggers: `SELECT n.nspname AS schema, c.relname AS table, t.tgname AS name, t.tgenabled AS enabled, pg_get_triggerdef(t.oid,true) AS definition FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${USER_NS} AND NOT t.tgisinternal`,
    routines: `SELECT n.nspname AS schema, p.proname AS name, pg_get_function_identity_arguments(p.oid) AS arguments, encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex') AS "definitionSha256" FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE ${USER_NS} AND p.prokind IN ('f','p')`,
  };
  const result = {};
  for (const [key, sql] of Object.entries(specs)) result[key] = await session.json(`SELECT coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) FROM (${sql}) q;`);
  return normalize(result);
}

async function snapshot(session, frontier) {
  const schema = await inventory(session);
  const tables = [];
  const relations = schema.relations.filter(r => ['r', 'p'].includes(r.kind));
  for (const r of relations) {
    if (r.schema === 'public' && r.name === '_prisma_migrations') continue;
    const excluded = frontier === 40 && r.schema === 'public' ? NEW_COLUMNS.filter(([t]) => t === r.name).map(([, c]) => c) : [];
    const payload = excluded.length ? `to_jsonb(t) - ARRAY[${excluded.map(qs).join(',')}]::text[]` : 'to_jsonb(t)';
    // Sorted SHA-256 row hashes retain duplicate multiplicity and ignore physical row order.
    const row = await session.json(`SELECT json_build_object('count',count(*)::text,'sha256',encode(sha256(convert_to(coalesce(string_agg(digest,'' ORDER BY digest COLLATE "C"),''),'UTF8')),'hex')) FROM (SELECT encode(sha256(convert_to((${payload})::text,'UTF8')),'hex') AS digest FROM ${qi(r.schema)}.${qi(r.name)} t) h;`);
    tables.push({ schema: r.schema, table: r.name, ...row });
  }
  const migrations = await session.json(`SELECT coalesce(jsonb_agg(jsonb_build_object('name',migration_name,'checksum',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL,'payloadSha256',encode(sha256(convert_to(to_jsonb(m)::text,'UTF8')),'hex')) ORDER BY migration_name), '[]'::jsonb) FROM public._prisma_migrations m;`);
  const sequenceState = [];
  for (const s of schema.sequences) {
    const sha256 = await session.json(`SELECT to_json(encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex')) FROM ${qi(s.schema)}.${qi(s.name)} s;`);
    sequenceState.push({ schema: s.schema, name: s.name, sha256 });
  }
  const zeroDefaults = [];
  if (frontier === 40) for (const [table, column] of NEW_COLUMNS) {
    const nonzero = await session.json(`SELECT to_json(count(*)::text) FROM public.${qi(table)} WHERE ${qi(column)} IS DISTINCT FROM 0::numeric;`);
    zeroDefaults.push({ table, column, nonzero });
  }
  return { frontier, schema, schemaSha256: hash(canonical(schema)), tables: normalize(tables), migrations, sequenceState, zeroDefaults, digestAlgorithm: 'SHA256(sorted concatenated SHA256(canonical full-row JSONB UTF8)); duplicates retained; UTC; excludes ONLY the authorized new columns at frontier40; Prisma history separate' };
}

function loadOwner() {
  requireThat((statSync(ENV_FILE).mode & 0o077) === 0, 'OWNER_ENV_MUST_BE_PRIVATE');
  const config = {};
  for (const line of readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^(?:export\s+)?([A-Z_]+)=(.*)$/);
    if (!m) continue;
    let value = m[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    config[m[1]] = value;
  }
  return ownerEnvironment(config);
}

function preconditions(expectedHead, expectedMigrationSha) {
  requireThat(/^[a-f0-9]{40}$/.test(expectedHead ?? '') && /^[a-f0-9]{64}$/.test(expectedMigrationSha ?? ''), 'EXPLICIT_SHA_PRECONDITIONS_REQUIRED');
  const head = run('git', ['rev-parse', 'HEAD']);
  requireThat(head === expectedHead, 'HEAD_PRECONDITION_CHANGED');
  const branch = run('git', ['branch', '--show-current']);
  requireThat(branch === 'fix/pos-global-total-adjustment', 'BRANCH_PRECONDITION');
  const migrationsRoot = path.join(ROOT, 'prisma/migrations');
  const inventory = readdirSync(migrationsRoot, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort().map(name => ({ name, checksum: hash(readFileSync(path.join(migrationsRoot, name, 'migration.sql'))) }));
  requireThat(inventory.length === 40 && inventory.at(-1).name === MIGRATION && inventory.at(-1).checksum === expectedMigrationSha, 'MIGRATION40_SHA_OR_FRONTIER_PRECONDITION');
  validateMigrationSql(readFileSync(path.join(migrationsRoot, MIGRATION, 'migration.sql'), 'utf8'));
  const attestationFile = readFileSync(path.join(ROOT, 'infra/release/migration-attestations.json'));
  const attestations = JSON.parse(attestationFile).attestations;
  requireThat(attestations.length === 1 && attestations[0].migrationName === '0001_initial', 'ATTESTATION_PRECONDITION');
  return { head, branch, migration40Sha256: expectedMigrationSha, schemaFileSha256: hash(readFileSync(path.join(ROOT, 'prisma/schema.prisma'))), historicalInventory: inventory.slice(0, 39), inventory, attestation: attestations[0], attestationFileSha256: hash(attestationFile), sidecarSha256: hash(readFileSync(fileURLToPath(import.meta.url))) };
}

function ownerInspection() {
  const value = inspect(OWNER.container);
  const ports = value.NetworkSettings?.Ports?.['5432/tcp'];
  requireThat(value.Name === '/' + OWNER.container && value.State?.Running && ports?.length === 1 && ports[0].HostIp === OWNER.host && ports[0].HostPort === OWNER.port, 'OWNER_CONTAINER_IDENTITY');
  return { ...OWNER, id: value.Id, image: value.Image };
}

function completion(child, code) {
  return new Promise((resolve, reject) => { child.once('error', () => reject(new Error(code))); child.once('close', status => status === 0 ? resolve() : reject(new Error(code))); });
}

async function restoreStream(ownerEnv, snapshotId, target) {
  requireThat(/^[a-f0-9]+-[a-f0-9]+-\d+$/i.test(snapshotId), 'EXPORTED_SNAPSHOT_ID_INVALID');
  const source = track(spawn('docker', ['exec', '-e', 'PGPASSWORD', '-e', 'PGOPTIONS', OWNER.container, 'pg_dump', '-h', '127.0.0.1', '-U', ownerEnv.PGUSER, '-d', OWNER.database, '--format=custom', '--no-owner', '--no-privileges', '--snapshot=' + snapshotId], { env: ownerEnv, stdio: ['ignore', 'pipe', 'pipe'] }));
  const restore = track(spawn('docker', ['exec', '-i', target.id, 'pg_restore', '-U', 'm40', '-d', target.database, '--no-owner', '--no-privileges', '--exit-on-error', '--single-transaction'], { stdio: ['pipe', 'ignore', 'pipe'] }));
  source.stderr.resume(); restore.stderr.resume();
  const timer = setTimeout(() => { source.kill('SIGKILL'); restore.kill('SIGKILL'); }, 180000);
  try { await Promise.all([completion(source, 'READ_ONLY_DUMP_FAILED_SANITIZED'), completion(restore, 'RESTORE_FAILED_SANITIZED'), pipeline(source.stdout, restore.stdin)]); }
  finally { clearTimeout(timer); source.kill(); restore.kill(); }
}

async function readSnapshot(env, frontier) {
  const s = new ReadOnlySession(env);
  try { await s.begin(); return await snapshot(s, frontier); } finally { await s.close(); }
}

function cloneEnvironment(identity, password) {
  return { ...baseEnvironment(), PGHOST: '127.0.0.1', PGPORT: identity.port, PGDATABASE: identity.database, PGUSER: 'm40', PGPASSWORD: password, PGOPTIONS: '-c default_transaction_read_only=on -c statement_timeout=120000 -c timezone=UTC -c datestyle=ISO,YMD -c extra_float_digits=3' };
}

async function rehearse(report, ownerEnv) {
  const nonce = randomBytes(8).toString('hex');
  const identity = { name: 'codex-m40-rehearsal-' + nonce, nonce, database: 'm40_' + nonce + '_test' };
  const password = randomBytes(32).toString('hex');
  let temp;
  let owner;
  try {
    identity.id = run('docker', ['run', '--detach', '--name', identity.name, '--label', 'inventory.migration40.rehearsal=' + nonce, '--network', 'bridge', '--publish', '127.0.0.1::5432', '--tmpfs', '/var/lib/postgresql/data:rw,nosuid,size=512m', '--memory', '768m', '--cpus', '1', '--security-opt', 'no-new-privileges', '--env', 'POSTGRES_PASSWORD', '--env', 'POSTGRES_USER=m40', '--env', 'POSTGRES_DB=' + identity.database, 'postgres:16-alpine'], { env: { ...baseEnvironment(), POSTGRES_PASSWORD: password }, code: 'DISPOSABLE_CONTAINER_CREATE_FAILED' });
    const info = inspect(identity.id);
    identity.port = info.NetworkSettings.Ports['5432/tcp'][0].HostPort;
    report.disposable = { ...identity, image: info.Image, network: 'existing-default-bridge', dataStorage: '512MB tmpfs; no persistent volume; no dump files', loopbackOnly: true };
    report.disposable.storageInspection = { mounts: info.Mounts, tmpfs: info.HostConfig.Tmpfs };
    const url = `postgresql://m40:${password}@127.0.0.1:${identity.port}/${identity.database}?schema=public`;
    guardClone(url, identity, info);
    const cloneEnv = cloneEnvironment(identity, password);
    let ready = false;
    for (let i = 0; i < 90; i++) {
      const r = spawnSync('psql', ['-XAtq', '-c', 'SELECT 1'], { env: cloneEnv, encoding: 'utf8', timeout: 1000 });
      if (r.status === 0) { ready = true; break; }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    requireThat(ready, 'CLONE_NOT_READY');
    owner = new ReadOnlySession(ownerEnv);
    await owner.begin();
    requireThat(owner.identity.database === OWNER.database, 'OWNER_DATABASE_IDENTITY');
    report.ownerBefore = await snapshot(owner, 39);
    report.attestedDrift = checkHistory(report.preconditions.historicalInventory, report.ownerBefore.migrations, report.preconditions.attestation);
    const exported = await owner.query('SELECT pg_export_snapshot();');
    guardClone(url, identity, inspect(identity.id));
    await restoreStream(ownerEnv, exported, identity);
    report.dumpRestore = { status: 'VERIFIED', format: 'pg_dump custom streamed directly to pg_restore', consistentExportedSnapshot: true, ownerReadOnly: true, retainedDumpFiles: 0 };
    await owner.close(); owner = null;
    report.cloneBefore = await readSnapshot(cloneEnv, 39);
    requireThat(same(report.ownerBefore, report.cloneBefore), 'RESTORED39_SNAPSHOT_DIFFERS_FROM_EXPORTED_OWNER');
    report.restored39ExactMatch = true;
    temp = mkdtempSync(path.join(tmpdir(), 'codex-m40-deploy-'));
    mkdirSync(path.join(temp, 'migrations'));
    copyFileSync(path.join(ROOT, 'prisma/schema.prisma'), path.join(temp, 'schema.prisma'));
    copyFileSync(path.join(ROOT, 'prisma/migrations/migration_lock.toml'), path.join(temp, 'migrations/migration_lock.toml'));
    for (const { name } of report.preconditions.inventory) {
      mkdirSync(path.join(temp, 'migrations', name));
      copyFileSync(path.join(ROOT, 'prisma/migrations', name, 'migration.sql'), path.join(temp, 'migrations', name, 'migration.sql'));
    }
    requireThat(same(report.preconditions, preconditions(report.preconditions.head, report.preconditions.migration40Sha256)), 'PRE_DEPLOY_FILES_CHANGED');
    for (const { name, checksum } of report.preconditions.inventory) requireThat(hash(readFileSync(path.join(temp, 'migrations', name, 'migration.sql'))) === checksum, 'STAGED_MIGRATION_CHANGED');
    requireThat(hash(readFileSync(path.join(temp, 'schema.prisma'))) === report.preconditions.schemaFileSha256, 'STAGED_SCHEMA_CHANGED');
    requireThat(!interrupted, 'INTERRUPTED');
    guardClone(url, identity, inspect(identity.id));
    run('pnpm', ['exec', 'prisma', 'migrate', 'deploy', '--schema', path.join(temp, 'schema.prisma')], { env: { ...baseEnvironment(), DATABASE_URL: url, PRISMA_HIDE_UPDATE_MESSAGE: '1' }, code: 'PRISMA_DEPLOY_FAILED_NO_GUARD_BYPASS' });
    report.deploy = { status: 'VERIFIED', command: 'pnpm exec prisma migrate deploy --schema <isolated-copy>/schema.prisma', target: 'own-disposable-clone-only', reset: false, guardBypass: false };
    report.cloneAfter = await readSnapshot(cloneEnv, 40);
    checkHistory(report.preconditions.inventory, report.cloneAfter.migrations, report.preconditions.attestation);
    report.comparison = compareSnapshots(report.cloneBefore, report.cloneAfter, report.preconditions.migration40Sha256);
    report.ownerAfter = await readSnapshot(ownerEnv, 39);
    report.ownerUnchangedDuringRehearsal = same(report.ownerBefore, report.ownerAfter);
    requireThat(report.ownerUnchangedDuringRehearsal, 'OWNER_CHANGED_EXTERNALLY_DURING_REHEARSAL');
    requireThat(same(report.owner, ownerInspection()), 'OWNER_CONTAINER_CHANGED');
    requireThat(same(report.preconditions, preconditions(report.preconditions.head, report.preconditions.migration40Sha256)), 'POST_DEPLOY_FILES_CHANGED');
    requireThat(!interrupted, 'INTERRUPTED');
    report.status = 'PASS';
  } finally {
    if (owner) await owner.close().catch(() => {});
    if (temp) rmSync(temp, { recursive: true, force: true });
    if (identity.id) {
      const found = inspect(identity.id);
      requireThat(found.Id === identity.id && found.Name === '/' + identity.name && found.Config.Labels['inventory.migration40.rehearsal'] === nonce, 'CLEANUP_IDENTITY_MISMATCH');
      run('docker', ['rm', '--force', identity.id], { code: 'OWN_CONTAINER_CLEANUP_FAILED' });
      const remaining = run('docker', ['ps', '-aq', '--no-trunc', '--filter', 'label=inventory.migration40.rehearsal=' + nonce]);
      requireThat(remaining === '', 'OWN_CONTAINER_STILL_EXISTS');
      report.cleanup = { status: 'VERIFIED', containerId: identity.id, containerName: identity.name, containerRemoved: true, tmpfsRemovedWithContainer: true, persistentVolumesCreated: 0, networksCreated: 0, dumpFilesCreated: 0, stagedPrismaFilesRemoved: !temp || !existsSync(temp), otherContainersTouched: false, pruneExecuted: false, backupsTouched: false };
    }
  }
}

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    requireThat(['--mode', '--expect-head', '--expect-migration-sha', '--output', '--baseline', '--expect-baseline-sha'].includes(argv[i]) && argv[i + 1] && !(argv[i] in out), 'CLI_ARGUMENT_INVALID');
    out[argv[i]] = argv[i + 1];
  }
  return out;
}

async function main() {
  const options = args(process.argv.slice(2));
  const mode = options['--mode'] ?? 'rehearse';
  requireThat(['rehearse', 'snapshot-owner', 'compare-owner'].includes(mode), 'NO_OWNER_APPLY_MODE');
  const output = path.resolve(ROOT, options['--output'] ?? REPORT);
  const reportRoot = path.join(ROOT, '.engineering/reports/pos-global-total-adjustment-2026-11-01/');
  requireThat(output.startsWith(reportRoot) && output.endsWith('.json') && !existsSync(output), 'REPORT_MUST_BE_NEW_OWN_JSON');
  const report = { version: 1, classification: 'VERIFIED_EVIDENCE_WHEN_PASS', status: 'RUNNING', startedAt: new Date().toISOString(), mode, ownerWriteModeExists: false, sourcePayloadOrCredentialsRecorded: false, memoryEnvironment: 'AGENT_MEMORY variables unset in this session', preconditions: preconditions(options['--expect-head'], options['--expect-migration-sha']), owner: ownerInspection() };
  const ownerEnv = loadOwner();
  let failure;
  const signal = () => { interrupted = true; for (const child of activeChildren) child.kill('SIGTERM'); };
  process.once('SIGINT', signal); process.once('SIGTERM', signal);
  try {
    if (mode === 'rehearse') await rehearse(report, ownerEnv);
    else if (mode === 'snapshot-owner') {
      report.ownerBefore = await readSnapshot(ownerEnv, 39);
      report.attestedDrift = checkHistory(report.preconditions.historicalInventory, report.ownerBefore.migrations, report.preconditions.attestation);
      report.status = 'PASS';
    } else {
      requireThat(options['--baseline'] && /^[a-f0-9]{64}$/.test(options['--expect-baseline-sha'] ?? ''), 'BASELINE_SHA_REQUIRED');
      const bytes = readFileSync(path.resolve(ROOT, options['--baseline']));
      requireThat(hash(bytes) === options['--expect-baseline-sha'], 'BASELINE_SHA_MISMATCH');
      const baseline = JSON.parse(bytes);
      requireThat(baseline.status === 'PASS' && ['rehearse', 'snapshot-owner'].includes(baseline.mode) && same(baseline.owner, report.owner) && same(baseline.preconditions, report.preconditions), 'BASELINE_IDENTITY_OR_SHA_PRECONDITION');
      report.baselineSha256 = hash(bytes);
      report.ownerAfter = await readSnapshot(ownerEnv, 40);
      checkHistory(report.preconditions.inventory, report.ownerAfter.migrations, report.preconditions.attestation);
      report.comparison = compareSnapshots(baseline.ownerBefore, report.ownerAfter, report.preconditions.migration40Sha256);
      report.status = 'PASS';
    }
  } catch (error) {
    report.status = 'FAIL';
    // Only our constant error codes enter the sanitized report, never driver stderr.
    report.error = /^[A-Z][A-Z0-9_]+$/.test(error.message) ? error.message : 'UNEXPECTED_ERROR_SANITIZED';
    failure = true;
  } finally {
    process.removeListener('SIGINT', signal); process.removeListener('SIGTERM', signal);
    report.finishedAt = new Date().toISOString();
    mkdirSync(path.dirname(output), { recursive: true });
    writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    process.stdout.write(JSON.stringify({ status: report.status, mode, report: path.relative(ROOT, output), reportSha256: hash(readFileSync(output)), error: report.error, ownerWriteExecuted: false, cleanup: report.cleanup?.status }) + '\n');
  }
  if (failure) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { process.stderr.write((/^[A-Z][A-Z0-9_]+$/.test(error.message) ? error.message : 'SIDECAR_FAILED_SANITIZED') + '\n'); process.exitCode = 1; });
}
