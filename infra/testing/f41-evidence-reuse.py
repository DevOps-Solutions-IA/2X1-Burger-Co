import hashlib,json,subprocess,sys,zipfile,re
from pathlib import Path
from datetime import datetime,timezone
def check(x,msg):
 if not x: raise ValueError(msg)
def digest(b): return hashlib.sha256(b).hexdigest()
def verify(root, source, candidate):
 def git(*a): return subprocess.check_output(['git','--no-replace-objects','-C',str(source),*a])
 def text(*a): return git(*a).decode().strip()
 def load(n): return json.loads((root/n).read_text())
 run,job,art=load('run.json'),load('jobs.json'),load('artifact.json')
 repo='DevOps-Solutions-IA/2X1-Burger-Co'; old='f3e1383d93594c9efef18317fe166065b3125d3d'
 origin='3f26607026d3bc3df8b887ca2e051c1df3b7e853'; chain='18fe3506aefd61d8241361dee6eaec5a4f1afeab'
 base='5eb9e622423ea4ca20f23edb0d1ef6d7599c169f'
 check(run['repository']['full_name']==repo and run['id']==49387272664 and run['head_sha']==old and run['event']=='push' and run['head_branch']=='main' and run['status']=='completed' and run['conclusion']=='success' and run['run_attempt']==1 and run['path']=='.github/workflows/ci.yml','source run identity')
 j=[x for x in job['jobs'] if x['name']=='phase3 / historical-parity']
 check(len(j)==1 and j[0]['conclusion']=='success' and j[0]['status']=='completed' and j[0]['run_id']==run['id'],'historical job')
 check(art['id']==16812858561 and art['name']==f'f41-{old}-{run["id"]}-1' and art['workflow_run']['id']==run['id'] and art['workflow_run']['head_sha']==old and art['workflow_run']['repository_id']==run['repository']['id'],'artifact identity')
 check(not art['expired'] and datetime.fromisoformat(art['expires_at'].replace('Z','+00:00'))>datetime.now(timezone.utc),'artifact validity')
 raw=(root/'history.zip').read_bytes()
 check('sha256:'+digest(raw)==art['digest'],'archive digest')
 with zipfile.ZipFile(root/'history.zip') as z:
  check(sorted(z.namelist())==sorted(['SHA256SUMS','commits.txt','inputs.txt','runner.txt','history.tap']),'archive layout')
  files={k:z.read(k) for k in z.namelist()}
 expected={n:digest(files[n]) for n in ['commits.txt','inputs.txt','runner.txt','history.tap']}
 check(dict((n,h) for h,n in [line.split() for line in files['SHA256SUMS'].decode().splitlines()])==expected,'internal hashes')
 commits=files['commits.txt'].decode().splitlines()
 check(commits==[text('show','-s','--format=%H %T %P',x) for x in [old,origin,chain]],'commit provenance')
 runner=files['runner.txt'].decode().splitlines()
 check(runner[:4]==[repo,old,str(run['id']),'1'] and len(runner)==6 and runner[5].startswith('v22.'),'runner provenance')
 check(re.fullmatch('[a-f0-9]{40}',candidate),'exact candidate')
 check(text('rev-parse',candidate)==candidate,'candidate identity')
 for x,y in [(origin,chain),(chain,base),(base,candidate),(old,candidate)]:
  git('merge-base','--is-ancestor',x,y)
 check(digest(git('diff','--raw','--no-renames','--no-abbrev',origin,chain))=='f4d5f1f2f975154e492a86d16d8f4d189798369dc6f6a3f596cc35d9d0fb80c6','historical delta 1')
 check(digest(git('diff','--raw','--no-renames','--no-abbrev',chain,base))=='ad6b2e41c9e8db3a5986a648efecf44459ef1ce96cd885dcecd3183b6a1c27d7','historical delta 2')
 recorded=dict((n,h) for h,n in [x.split() for x in files['inputs.txt'].decode().splitlines()])
 required=['infra/testing/owner-parity.test.mjs','infra/testing/owner-parity.f41-release-chain.json','infra/testing/owner-parity.f41-release-chain.test.mjs','infra/testing/phase3-f41-history.test.mjs']
 check(set(recorded)==set(required),'input inventory')
 for n in required:
  check(digest(git('show',old+':'+n))==recorded[n] and digest(git('show',candidate+':'+n))==recorded[n],'changed input '+n)
 for n in ['infra/testing/owner-parity.f41-owner3354-review.json']:
  check(git('show',old+':'+n)==git('show',candidate+':'+n),'changed input '+n)
 for x,names in [(origin,required[:1]+['infra/testing/owner-parity.f41-owner3354-review.json']),(chain,required[1:3])]:
  git('diff','--exit-code',x,candidate,'--',*names)
 check(digest(git('show',old+':.github/workflows/phase3-operational-ci.yml'))=='30187c86fa8df6fdc6e65c39533f030279b42207eacc503ead1703c85d1e0d10','source workflow identity')
 binding='infra/testing/schema46-binding.mjs'
 for x in [old,candidate]:
  check(re.search(r"^export const base = '"+base+"';$",git('show',x+':'+binding).decode(),re.M),'historical base binding')
 tap=files['history.tap'].decode().splitlines()
 for n in [6,54]:
  for marker in [f'# 1..{n}',f'# \\# tests {n}',f'# \\# pass {n}']:
   check(tap.count(marker)==1,'incomplete nested TAP '+marker)
 for marker in ['# \\# fail 0','# \\# skipped 0','# \\# cancelled 0','# \\# todo 0']:
  check(tap.count(marker)==2,'nested TAP '+marker)
 for marker in ['1..1','# tests 1','# pass 1','# fail 0','# skipped 0','# cancelled 0','# todo 0']:
  check(tap.count(marker)==1,'outer TAP '+marker)
 check(not any(re.match(r'^(?:# )?not ok \d+',x) for x in tap),'failed TAP result')
 seconds=(datetime.fromisoformat(j[0]['completed_at'].replace('Z','+00:00'))-datetime.fromisoformat(j[0]['started_at'].replace('Z','+00:00'))).total_seconds()
 return {'verdict':'REUSE_ELIGIBLE_HISTORICAL_ONLY','candidate':candidate,'source_run':run['id'],'artifact':art['id'],'archive_digest':art['digest'],'historical_cases':60,'source_job_seconds':int(seconds),'new_binding_and_other_required_gates':'NOT_CERTIFIED_BY_THIS_CHECK','mode':'REUSED','new_execution':False}
if __name__=='__main__':
 print(json.dumps(verify(Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3]),indent=2))
