import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { test } from 'node:test';
import ts from 'typescript';
import { chromium } from '@playwright/test';

const require=createRequire(import.meta.url);
const source=ts.transpileModule(readFileSync(new URL('../src/lib/api.ts',import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
// Load the real API client in two real Chromium pages. A local test-only
// server models a rotating HttpOnly cookie, rejects reuse, and records overlap.
test('two browser tabs serialize refresh cookie rotation without sharing bearer tokens',async t=>{
  let generation=0, active=0, peak=0, calls=0, reuse=0, refreshStatus=0, profileReads=0;
  const server=createServer(async(req,res)=>{
    const headers={'Content-Type':'application/json'};
    if(req.url==='/api/auth/refresh'){
      calls++;
      if (refreshStatus) {res.writeHead(refreshStatus,headers);res.end('{}');return;}
      active++;peak=Math.max(peak,active);
      const cookie=(req.headers.cookie??'').match(/(?:^|; )test_refresh=(\d+)/)?.[1];
      await new Promise(r=>setTimeout(r,120));
      active--;
      if(Number(cookie)!==generation||cookie===undefined){reuse++;res.writeHead(401,headers);res.end('{}');return;}
      generation++;
      res.writeHead(200,{...headers,'Set-Cookie':'test_refresh='+generation+'; Path=/; HttpOnly; SameSite=Lax'});
      res.end(JSON.stringify({accessToken:'fixture-'+generation}));return;
    }
    if(req.url==='/api/auth/me'){
      profileReads++;res.writeHead(503,headers);res.end('{}');return;
    }
    res.writeHead(200,{'Content-Type':'text/html','Set-Cookie':'test_refresh=0; Path=/; HttpOnly; SameSite=Lax'});res.end('<!doctype html><title>Test</title>');
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>server.close(r)));
  const browser=await chromium.launch({headless:true});t.after(()=>browser.close());
  const context=await browser.newContext();
  try{
    const pages=await Promise.all([context.newPage(),context.newPage()]);
    const origin='http://127.0.0.1:'+server.address().port;
    await Promise.all(pages.map(p=>p.goto(origin)));
    // Zod is used here only for the response schema. Inject its actual browser
    // bundle rather than a permissive replacement.
    const zod= require.resolve('zod');
    const modules=[],ids=new Map();
    function collect(file){
      if(ids.has(file))return ids.get(file);
      const id=modules.length;ids.set(file,id);modules.push(null);
      const raw=readFileSync(file,'utf8'),deps={};
      for(const [,dep] of raw.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g))deps[dep]=collect(createRequire(file).resolve(dep));
      modules[id]={raw,deps};return id;
    }
    const root=collect(zod);
    for(const page of pages)await page.addScriptTag({content:`(()=>{const modules=${JSON.stringify(modules)},cache={};function load(id){if(cache[id])return cache[id].exports;const m=cache[id]={exports:{}};const x=modules[id];new Function('require','module','exports','process',x.raw)(n=>load(x.deps[n]),m,m.exports,{env:{NODE_ENV:'test'}});return m.exports;}const m={exports:{}};new Function('require','module','exports','process',${JSON.stringify(source)})(n=>{if(n!=='zod')throw Error(n);return load(${root});},m,m.exports,{env:{}});window.api=m.exports;})();`});
    const result=await Promise.all(pages.map(p=>p.evaluate(async()=>({ok:await window.api.tryRefreshToken(),token:window.api.getAccessToken()}))));
    assert.equal(calls,2);
    assert.equal(peak,1);
    assert.equal(reuse,0);
    assert.ok(result.every(x=>x.ok));
    assert.notEqual(result[0].token,result[1].token);
    refreshStatus=503;
    const transient=await pages[0].evaluate(()=>window.api.refreshSessionForBootstrap());
    assert.deepEqual(transient,{refreshed:false,failureReason:'transient',status:503});
    assert.equal(calls,3);
    refreshStatus=401;
    const unauthorized=await pages[0].evaluate(()=>window.api.refreshSessionForBootstrap());
    assert.deepEqual(unauthorized,{refreshed:false,failureReason:'unauthorized',status:401});
    assert.equal(calls,4);
    const me=await pages[0].evaluate(async()=>{
      try {await window.api.meRequest({bootstrap:true,signal:new AbortController().signal});}
      catch(error){return error.status;}
    });
    assert.equal(me,503);
    assert.equal(profileReads,1);
    assert.equal(calls,4);
  }finally{await context.close();}
});
