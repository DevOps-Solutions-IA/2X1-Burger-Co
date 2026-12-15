import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const fail = (code) => { throw new Error('OWNER_MIGRATION_' + code); };
const hash = /^[a-f0-9]{64}$/;
export function validateMigrationTarget(runtimeUrl, ownerUrl) {
  let runtime, owner;
  try { runtime = new URL(runtimeUrl); owner = new URL(ownerUrl); } catch { fail('INVALID_URL'); }
  for (const url of [runtime, owner]) {
    if (!['postgresql:', 'postgres:'].includes(url.protocol) || !url.hostname ||
        !/^\/[a-zA-Z0-9_]+$/.test(url.pathname) || !url.password ||
        (url.searchParams.get('schema') ?? 'public') !== 'public') fail('INVALID_TARGET');
  }
  if (runtime.username !== 'release_api' || owner.username !== 'release_owner' ||
      runtime.hostname !== owner.hostname || (runtime.port || '5432') !== (owner.port || '5432') ||
      runtime.pathname !== owner.pathname) fail('ROLE_OR_TARGET_MISMATCH');
  return { database: runtime.pathname.slice(1) };
}
export function verifyMigrationPlan(rows, inventory, name, checksum, sql) {
  if (!Array.isArray(rows) || !Array.isArray(inventory) || !inventory.length ||
      !hash.test(checksum) || createHash('sha256').update(sql).digest('hex') !== checksum ||
      inventory.at(-1)?.name !== name || inventory.at(-1)?.checksum !== checksum ||
      new Set(inventory.map(x => x.name)).size !== inventory.length ||
      !inventory.every(x => /^[a-zA-Z0-9_]+$/.test(x.name) && hash.test(x.checksum))) fail('PLAN_INVALID');
  const applied = rows.filter(x => x.finished && !x.rolledBack);
  const prefix = inventory.slice(0,-1);
  if (applied.length !== prefix.length || !prefix.every((x,i) =>
      x.name === applied[i]?.name && x.checksum === applied[i]?.checksum)) fail('FRONTIER_MISMATCH');
  for (const row of rows) {
    if (row.finished && !row.rolledBack) continue;
    const expected = inventory.find(x => x.name === row.name);
    if (row.finished || !row.rolledBack || row.steps !== 0 || !expected ||
        expected.checksum !== row.checksum) fail('UNRESOLVED_HISTORY');
  }
  return { from: applied.length, to: inventory.length, name };
}
async function main() {
  const runtimeUrl = process.env.DATABASE_URL;
  const file = process.env.MIGRATION_DATABASE_URL_FILE;
  if (!file) fail('OWNER_SECRET_FILE_REQUIRED');
  const ownerUrl = readFileSync(file, 'utf8').trim();
  const target = validateMigrationTarget(runtimeUrl, ownerUrl);
  const { PrismaClient } = await import('@prisma/client');
  const client = new PrismaClient({ datasourceUrl: ownerUrl });
  const runtime = new PrismaClient({ datasourceUrl: runtimeUrl });
  const manifest = JSON.parse(readFileSync(process.env.RELEASE_MANIFEST_PATH || '/app/release-manifest.json','utf8'));
  const root = process.cwd();
  const name = process.env.EXPECTED_MIGRATION_NAME;
  const checksum = process.env.EXPECTED_MIGRATION_SHA256;
  if (!name || !/^[a-zA-Z0-9_]+$/.test(name)) fail('MIGRATION_NAME_INVALID');
  let plan;
  try {
    const [o] = await client.$queryRaw`SELECT current_user::text AS role, current_database() AS db,
      has_schema_privilege(current_user,'public','CREATE') AS can_create,
      pg_get_userbyid(c.relowner) AS table_owner
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname='_prisma_migrations'`;
    const [r] = await runtime.$queryRaw`SELECT current_user::text AS role, current_database() AS db,
      has_schema_privilege(current_user,'public','CREATE') AS can_create`;
    if (o?.role !== 'release_owner' || o?.db !== target.database || o?.can_create !== true ||
        o?.table_owner !== 'release_owner' || r?.role !== 'release_api' ||
        r?.db !== target.database || r?.can_create !== false) fail('DATABASE_ROLE_GUARD');
    const rows = await client.$queryRaw`SELECT migration_name AS name, checksum,
      finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS "rolledBack",
      applied_steps_count AS steps FROM public._prisma_migrations ORDER BY migration_name`;
    plan = verifyMigrationPlan(rows,manifest.migrationInventory,name,checksum,
      readFileSync(resolve(root,'prisma','migrations',name,'migration.sql')));
  } finally { await Promise.all([client.$disconnect(),runtime.$disconnect()]); }
  // No runtime startup, no other migrations, and no owner URL in command-line arguments or logs.
  // The caller must fence writes and verify the encrypted backup and physical schema before execution.
  const env = { ...process.env, DATABASE_URL: ownerUrl };
  delete env.MIGRATION_DATABASE_URL_FILE;
  const child = spawnSync(process.execPath,[resolve(root,'node_modules/prisma/build/index.js'),
    'migrate','deploy','--schema','prisma/schema.prisma'],
    { cwd:root,env,encoding:'utf8',timeout:90000,maxBuffer:1024*1024 });
  if (child.status !== 0) {
    const code = (child.stderr || '').match(/\bP\d{4}\b/)?.[0] || 'CLI_FAILURE';
    fail(code);
  }
  console.log(JSON.stringify({ status:'PASS',role:'release_owner',runtimeRole:'release_api',...plan }));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e=>{console.error(/^OWNER_MIGRATION_[A-Z0-9_]+$/.test(e.message) ? e.message : 'OWNER_MIGRATION_FAILED');process.exitCode=1;});
}
