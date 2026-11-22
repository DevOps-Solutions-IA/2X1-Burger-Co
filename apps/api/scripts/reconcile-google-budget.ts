import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { PrismaService } from '../src/prisma/prisma.service';
import { parseGoogleBudgetReconciliation, reconcileGoogleMonthlyBudget } from '../src/delivery/providers/google-budget-reconciliation';

async function main() {
  const args = process.argv.slice(2);
  const inputAt = args.indexOf('--input');
  const containerAt = args.indexOf('--local-postgres-container');
  if (inputAt < 0 || !args[inputAt + 1] || args.some((arg, index) =>
    index !== inputAt + 1 && index !== containerAt + 1 && !['--input', '--apply', '--confirm-account-usage', '--local-postgres-container', '--raise-only'].includes(arg))) {
    throw new Error('GOOGLE_BUDGET_ARGUMENTS_INVALID');
  }
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== '127.0.0.1'
    || !/^\w*(?:_local|_test)\w*$/.test(url.pathname.slice(1)) || process.env.NODE_ENV === 'production') {
    throw new Error('GOOGLE_BUDGET_LOCAL_DATABASE_REQUIRED');
  }
  const containerName = args[containerAt + 1];
  if (containerAt < 0 || !['2x1-local-integrated-postgres-1', 'codex-google-budget-test-20261109'].includes(containerName ?? '')) {
    throw new Error('GOOGLE_BUDGET_LOCAL_CONTAINER_REQUIRED');
  }
  const [container] = JSON.parse(execFileSync('docker', ['--host', 'unix:///var/run/docker.sock', 'inspect', containerName!],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })) as Array<{
      State: { Running: boolean }; Config: { Labels: Record<string, string> };
      NetworkSettings: { Ports: Record<string, Array<{ HostIp: string; HostPort: string }> | null> };
    }>;
  const ports = container?.NetworkSettings.Ports['5432/tcp'];
  if (!container?.State.Running || !ports?.length || ports.some(port => port.HostIp !== '127.0.0.1' || port.HostPort !== url.port)
    || !(container.Config.Labels['com.docker.compose.project'] === '2x1-local-integrated'
      || container.Config.Labels['audit.owner'] === 'codex-google-monthly-budget')) {
    throw new Error('GOOGLE_BUDGET_LOCAL_CONTAINER_MISMATCH');
  }
  const input: unknown = JSON.parse(readFileSync(args[inputAt + 1]!, 'utf8'));
  const evidence = parseGoogleBudgetReconciliation(input, new Date());
  if ((evidence.mode === 'RAISE_ONLY') !== args.includes('--raise-only')) throw new Error('GOOGLE_BUDGET_MODE_CONFIRMATION_REQUIRED');
  if (!args.includes('--apply')) {
    console.log(JSON.stringify({ status: 'INPUT_VALIDATED_ONLY', initialized: false, providerActivated: false }));
    return;
  }
  if (!args.includes('--confirm-account-usage')) throw new Error('GOOGLE_BUDGET_EXTERNAL_RECONCILIATION_REQUIRED');
  const prisma = new PrismaService();
  try {
    const result = await reconcileGoogleMonthlyBudget(prisma, input);
    console.log(JSON.stringify({ status: 'RECONCILED', ...result, providerActivated: false }));
  } finally { await prisma.$disconnect(); }
}

main().catch(() => {
  console.error('Google budget reconciliation rejected. Verify local database, evidence, month and existing initialization. No reset is supported.');
  process.exitCode = 1;
});
