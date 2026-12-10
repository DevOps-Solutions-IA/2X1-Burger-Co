import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const database = 'pos_global_adjustment_quality_test';

export function qualityDatabaseTarget(env) {
  const fail = () => { throw new Error('POS_ADJUSTMENT_CI_TARGET: exact ephemeral quality database required.'); };
  if (env.CI !== 'true' || env.GITHUB_ACTIONS !== 'true' ||
      env.GITHUB_REPOSITORY?.toLowerCase() !== 'devops-solutions-ia/2x1-burger-co') fail();
  const port = env.F45_QUALITY_PG_PORT === '15432' ? '15432' : '5432';
  if (env.F45_QUALITY_PG_PORT !== undefined && env.F45_QUALITY_PG_PORT !== port) fail();
  if (port === '15432' && (env.RUNNER_ENVIRONMENT !== 'self-hosted' ||
      env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.GITHUB_REF !== 'refs/heads/main')) fail();
  let url;
  try { url = new URL(env.DATABASE_URL); } catch { fail(); }
  if (url.protocol !== 'postgresql:' || url.hostname !== 'localhost' ||
      url.port !== port || url.pathname !== '/inventory_fastfood_system_test' ||
      url.username !== 'postgres' || !url.password || url.hash || url.search !== '?schema=public') fail();
  const target = new URL(url);
  target.pathname = `/${database}`;
  // This job-local database deliberately runs three competing transactions
  // plus an independent pg_stat_activity observer. Prisma's default pool of
  // three can starve that observer, leaving the row-lock holder unreleased
  // until its 10-second transaction deadline. Reserve enough connections for
  // the actual concurrency proof; the guarded source/port remain unchanged.
  target.searchParams.set('connection_limit', '12');
  target.searchParams.set('pool_timeout', '30');
  return {
    database,
    url: target.href,
    pgEnvironment: {
      PGHOST: 'localhost', PGPORT: port, PGDATABASE: 'inventory_fastfood_system_test',
      PGUSER: 'postgres', PGPASSWORD: decodeURIComponent(url.password),
    },
  };
}

function run(command, args, env, timeout = 240_000) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit', timeout });
  if (result.error || result.status !== 0) throw new Error(`POS adjustment CI command failed: ${command}`);
}

function main() {
  const target = qualityDatabaseTarget(process.env);
  // Never truncate quality's shared fixtures or relax the local integration DB guard.
  run('psql', ['--no-psqlrc', '--set', 'ON_ERROR_STOP=1', '--command',
    `CREATE DATABASE ${database};`], { ...process.env, ...target.pgEnvironment });
  const env = { ...process.env, DATABASE_URL: target.url, TEST_DATABASE_URL: target.url };
  run('pnpm', ['exec', 'prisma', 'migrate', 'deploy', '--schema', 'prisma/schema.prisma'], env);
  run('pnpm', ['--dir', 'apps/api', 'exec', 'jest', '--runTestsByPath',
    'src/modules/orders/order-total-adjustment.spec.ts',
    'src/modules/orders/order-recovery.policy.spec.ts',
    'src/modules/orders/orders.recovery-financial-safety.spec.ts',
    'src/modules/orders/receipt-business-profile.spec.ts',
    'src/modules/orders/orders.global-adjustment.integration.spec.ts',
    'src/modules/sales/sales.global-adjustment.integration.spec.ts',
    'src/modules/orders/delivery-receipt.adjustments.spec.ts',
    'src/modules/reports/reports.adjustments.spec.ts',
    'src/modules/cash-register/cash-register.adjustments.spec.ts',
    'src/modules/sales/sale-receipt.financials.spec.ts',
    'src/modules/sales/sale-receipt.renderer.spec.ts',
    'src/modules/settings/settings.service.spec.ts',
    'src/modules/settings/thermal-printer-settings.spec.ts',
    'src/modules/settings/thermal-printer-test.renderer.spec.ts',
    '--runInBand', '--detectOpenHandles'], env);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
