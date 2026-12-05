// Offline admission for the isolated 3355 clone. Never accepts a production target.
// The exact running API image supplies the EXISTING reconciliation implementation.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { verifyIsolatedTarget } from './google-budget-isolated-target.mjs';

const sha = b => createHash('sha256').update(b).digest('hex');
function docker(args, input) {
  const p = spawnSync('docker', ['--host','unix:///var/run/docker.sock',...args], {
    input, encoding:'utf8', maxBuffer: 8*1024*1024, timeout:30000,
    stdio:['pipe','pipe','pipe'],
  });
  if (p.status !== 0 || p.error) throw new Error('ISOLATED_OPERATOR_COMMAND_FAILED');
  return p.stdout;
}
const worker = String.raw`
const fs=require('node:fs');
const input=JSON.parse(fs.readFileSync(0,'utf8'));
(async()=>{
  const b=input.boundary,u=new URL(process.env.DATABASE_URL);
  if (!['test','development'].includes(process.env.NODE_ENV) ||
    process.env.DELIVERY_EXTERNAL_PROVIDERS_ENABLED!=='false' ||
    u.protocol!=='postgresql:' || u.hostname!==b.databaseHost || u.port!=='5432' ||
    u.pathname!=='/'+b.databaseName || u.hash ||
    [...u.searchParams.keys()].some(k=>k!=='schema') ||
    (u.searchParams.has('schema')&&u.searchParams.get('schema')!=='public'))
    throw Error('BOUNDARY_CHANGED');
  const dns=require('node:dns').promises;
  const ips=await dns.lookup(b.databaseHost,{all:true,family:4});
  if (ips.length!==1 || ips[0].address!==b.databaseIp) throw Error('DNS_MISMATCH');
  u.hostname=b.databaseIp;
  process.env.DATABASE_URL=u.toString();
  const {PrismaService}=require('/app/apps/api/dist/prisma/prisma.service.js');
  const {parseGoogleBudgetReconciliation,reconcileGoogleMonthlyBudget}=require('/app/apps/api/dist/delivery/providers/google-budget-reconciliation.js');
  const evidence=parseGoogleBudgetReconciliation(input.evidence,new Date());
  if ((evidence.mode==='RAISE_ONLY')!==input.raiseOnly) throw Error('MODE_MISMATCH');
  const prisma=new PrismaService();
  try {
    const rows=await prisma.$queryRawUnsafe("SELECT current_database() AS db, host(inet_server_addr()) AS ip, pg_is_in_recovery() AS recovery");
    if(rows.length!==1 || rows[0].db!==b.databaseName || rows[0].ip!==b.databaseIp || rows[0].recovery!==false) throw Error('DATABASE_MISMATCH');
    if (!input.apply) { console.log(JSON.stringify({status:'INPUT_AND_TARGET_VALIDATED_ONLY',initialized:false,providerActivated:false})); return; }
    const result=await reconcileGoogleMonthlyBudget(prisma,input.evidence);
    console.log(JSON.stringify({status:'RECONCILED',...result,providerActivated:false}));
  } finally { await prisma.$disconnect(); }
})().catch(()=>{console.error('ISOLATED_RECONCILIATION_REJECTED');process.exitCode=1});
`;
try {
  const a=process.argv.slice(2), opts=new Map();
  const paths=new Set(['--target','--input','--billing-report']);
  const flags=new Set(['--apply','--confirm-account-usage','--raise-only']);
  for(let i=0;i<a.length;i++){
    const k=a[i];if(opts.has(k)||(!paths.has(k)&&!flags.has(k)))throw Error('ARGS');
    if(paths.has(k)){const v=a[++i];if(!v||v.startsWith('--'))throw Error('ARGS');opts.set(k,v);}
    else opts.set(k,true);
  }
  for(const k of paths)if(!opts.has(k))throw Error('ARGS');
  if(opts.has('--apply')!==opts.has('--confirm-account-usage'))throw Error('CONFIRM');
  const target=JSON.parse(readFileSync(opts.get('--target'),'utf8'));
  const evidence=JSON.parse(readFileSync(opts.get('--input'),'utf8'));
  const report=readFileSync(opts.get('--billing-report'));
  if(!report.length||sha(report)!==evidence.evidenceSha256)throw Error('EVIDENCE_HASH');
  // Validate literal identifiers before asking Docker to inspect them.
  for(const k of ['apiId','dbId','networkId'])if(!/^[a-f0-9]{64}$/.test(target[k]??''))throw Error('TARGET');
  const [api,db]=JSON.parse(docker(['inspect',target.apiId,target.dbId]));
  const [network]=JSON.parse(docker(['network','inspect',target.networkId]));
  const boundary=verifyIsolatedTarget(target,api,db,network);
  const output=docker(['exec','-i',boundary.apiId,'node','-e',worker],
    JSON.stringify({boundary,evidence,apply:opts.has('--apply'),raiseOnly:opts.has('--raise-only')}));
  const result=JSON.parse(output);
  if(!['INPUT_AND_TARGET_VALIDATED_ONLY','RECONCILED'].includes(result.status)||result.providerActivated!==false)throw Error('RESULT');
  console.log(JSON.stringify(result));
} catch { console.error('Google isolated reconciliation rejected; verify exact target, report, mode and external usage. Do not retry an uncertain apply blindly.');process.exitCode=1; }
