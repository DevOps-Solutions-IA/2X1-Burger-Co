import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyIsolatedTarget } from './google-budget-isolated-target.mjs';
const a='a'.repeat(64),d='d'.repeat(64),n='b'.repeat(64),s='c'.repeat(40);
function fixture(){
 const target={apiId:a,dbId:d,networkId:n,apiImage:'sha256:'+a,dbImage:'sha256:'+d,releaseSha:s};
 const name='2x1-f41-auditfix-lab1-net',dbName='2x1-f41-auditfix-lab1-db',apiName='2x1-f41-3355-abcdef0-api';
 const api={Id:a,Name:'/'+apiName,Image:target.apiImage,State:{Running:true},Config:{Labels:{'org.opencontainers.image.revision':s},Env:['NODE_ENV=test','DELIVERY_EXTERNAL_PROVIDERS_ENABLED=false','DATABASE_URL=postgresql://qa:synthetic@'+dbName+':5432/inventory_local_kds_clean_test?schema=public']},NetworkSettings:{Networks:{[name]:{NetworkID:n,IPAddress:'10.247.240.82'}}}};
 const db={Id:d,Name:'/'+dbName,Image:target.dbImage,State:{Running:true},HostConfig:{NetworkMode:name,PortBindings:{}},NetworkSettings:{Networks:{[name]:{NetworkID:n,IPAddress:'10.247.240.81'}}}};
 const network={Id:n,Name:name,Internal:true,Containers:{[a]:{Name:apiName},[d]:{Name:dbName}}};
 return {target,api,db,network,name};
}
const run=f=>verifyIsolatedTarget(f.target,f.api,f.db,f.network);
test('admits only pinned internal 3355 clone without leaking URL or credentials',()=>{
 const r=run(fixture());assert.equal(r.databaseName,'inventory_local_kds_clean_test');
 assert.equal(r.databaseIp,'10.247.240.81');assert.doesNotMatch(JSON.stringify(r),/synthetic|DATABASE_URL|postgresql/);
});
for(const [name,mutate] of [
 ['wrong release',f=>f.target.releaseSha='e'.repeat(40)],
 ['wrong image',f=>f.api.Image='sha256:'+'e'.repeat(64)],
 ['wrong target ID',f=>f.target.dbId='e'.repeat(64)],
 ['public network',f=>f.network.Internal=false],
 ['published port',f=>f.db.HostConfig.PortBindings={'5432/tcp':[{HostIp:'127.0.0.1',HostPort:'5555'}]}],
 ['second DB network',f=>f.db.NetworkSettings.Networks.other={} ],
 ['wrong network member',f=>delete f.network.Containers[d]],
 ['production runtime',f=>f.api.Config.Env[0]='NODE_ENV=production'],
 ['provider already enabled',f=>f.api.Config.Env[1]='DELIVERY_EXTERNAL_PROVIDERS_ENABLED=true'],
 ['foreign database host',f=>f.api.Config.Env[2]=f.api.Config.Env[2].replace('2x1-f41-auditfix-lab1-db','remote')],
 ['foreign database',f=>f.api.Config.Env[2]=f.api.Config.Env[2].replace('inventory_local_kds_clean_test','production')],
 ['connection override',f=>f.api.Config.Env[2]+='&host=remote'],
 ['stopped database',f=>f.db.State.Running=false],
 ['arbitrary container name',f=>f.db.Name='/other-db'],
 ['unexpected target field',f=>f.target.force=true],
])test('rejects '+name,()=>{const f=fixture();mutate(f);assert.throws(()=>run(f),/GOOGLE_BUDGET_ISOLATED_TARGET_MISMATCH/);});
