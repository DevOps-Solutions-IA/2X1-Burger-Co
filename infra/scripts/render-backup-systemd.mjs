import { lstatSync, realpathSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
const root = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
const canonical = value => {
  if (typeof value !== 'string' || !/^\/[A-Za-z0-9._/-]+$/.test(value) || value.split('/').includes('..')) throw new Error('Absolute canonical path required');
  const real = realpathSync(value);
  if (real !== path.resolve(value) || !/^\/[A-Za-z0-9._/-]+$/.test(real)) throw new Error('Symlink or unsafe path rejected');
  return real;
};
const { values: v } = parseArgs({options:{'runtime-env':{type:'string'},'compose-file':{type:'string'},'compose-env':{type:'string'},'compose-project':{type:'string'},'postgres-service':{type:'string'},'backup-dir':{type:'string'},'output-dir':{type:'string'},unit:{type:'string'},schedule:{type:'string'},'run-as':{type:'string'}},strict:true,allowPositionals:false});
const env=canonical(v['runtime-env']), compose=canonical(v['compose-file']), composeEnv=canonical(v['compose-env']), out=canonical(v['output-dir']), backup=canonical(v['backup-dir']);
for(const f of [env,composeEnv]) {const s=lstatSync(f);if(!s.isFile()||(s.mode&0o077)!==0||(s.mode&0o400)===0) throw new Error('Environment files must be private readable files');}
if(!lstatSync(compose).isFile()||!lstatSync(out).isDirectory()||!lstatSync(backup).isDirectory()||backup==='/') throw new Error('Invalid file or directory');
for(const key of ['unit','compose-project','postgres-service']) if(!/^[a-z0-9][a-z0-9_-]{2,79}$/.test(v[key]??'')) throw new Error(`Explicit valid ${key} required`);
const user=v['run-as'];if(user!==undefined&&(!/^[a-z_][a-z0-9_-]{0,31}$/.test(user)||user==='root')) throw new Error('A non-root service user is required');
const match=/^(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+\*$/.exec(v.schedule??'');if(!match||Number(match[1])>59||Number(match[2])>23)throw new Error('Explicit daily UTC schedule required');
const two=n=>String(Number(n)).padStart(2,'0');const calendar=`*-*-* ${two(match[2])}:${two(match[1])}:00 UTC`;
// backup.sh parses the private file as data, not executable shell. Reject conflicting orchestration values.
const keys=['COMPOSE_FILE','COMPOSE_ENV_FILES','COMPOSE_PROJECT_NAME','POSTGRES_SERVICE','BACKUP_DIR','RUNTIME_ENV_FILE'];
for(const line of readFileSync(env,'utf8').split(/\r?\n/)){const key=line.split('=')[0].trim();if(keys.includes(key))throw new Error(`Runtime file must not override explicit scheduler control: ${key}`);}
const service=`[Unit]\nDescription=2X1 encrypted PostgreSQL backup (${v.unit})\n\n[Service]\nType=oneshot\n${user?`User=${user}\n`:''}WorkingDirectory=${root}\nEnvironment=RUNTIME_ENV_FILE=${env}\nEnvironment=COMPOSE_FILE=${compose}\nEnvironment=COMPOSE_ENV_FILES=${composeEnv}\nEnvironment=COMPOSE_PROJECT_NAME=${v['compose-project']}\nEnvironment=POSTGRES_SERVICE=${v['postgres-service']}\nEnvironment=BACKUP_DIR=${backup}\nExecStart=/usr/bin/bash ${root}/infra/scripts/backup.sh\nUMask=0077\nNoNewPrivileges=true\nTimeoutStartSec=3600\n`;
const timer=`[Unit]\nDescription=2X1 daily backup (${v.unit})\n\n[Timer]\nOnCalendar=${calendar}\nAccuracySec=1s\nPersistent=true\nUnit=${v.unit}.service\n\n[Install]\nWantedBy=timers.target\n`;
const files=[[`${v.unit}.service`,service],[`${v.unit}.timer`,timer]];if(files.some(([n])=>existsSync(path.join(out,n))))throw new Error('Existing unit will not be overwritten');for(const [n,s] of files)writeFileSync(path.join(out,n),s,{flag:'wx',mode:0o600});console.log(`Rendered ${v.unit}: ${calendar}; installation not performed`);
