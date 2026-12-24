import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

const html = readFileSync(new URL('../../public/index.html', import.meta.url), 'utf8');
// The test works against the actual version in the repository, not copied functions.
const rest = readFileSync(new URL('../src/rest/index.ts', import.meta.url), 'utf8');
class AuthError extends Error { constructor(status, message) { super(message); this.status = status; } }
const source = stripTypeScriptTypes(rest).replace(/^\s*import\s*\{[\s\S]*?\}\s*from\s*["'][^"']+["'];/m, '').replace(/\bexport\s+(?=(?:async\s+)?function\b)/g, '');
const backend = runInNewContext(source + '\n({stateEndpoint,nextStateVersion,timestamp})', { AuthError, URL, Request, Response, TextDecoder, Date, JSON, Set, Array, Object });

test('legacy exact version, stale write rejection, owner isolation and unique canonical version', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE cf_state(user_id TEXT PRIMARY KEY,data TEXT NOT NULL,updated_at TEXT NOT NULL)');
    const old = '2026-12-23T12:03:53.487Z';
    db.prepare('INSERT INTO cf_state VALUES(?,?,?)').run('owner', '{"sessions":[1,2]}', old);
    db.prepare('INSERT INTO cf_state VALUES(?,?,?)').run('other', '{"sessions":[3]}', old);
    const env = { DB: { prepare(sql) { return { bind(...args) { return { async first() {
      const stmt = db.prepare(sql);
      return /\?\d/.test(sql) ? stmt.get(Object.fromEntries(args.map((a,i)=>[String(i+1),a]))) ?? null : stmt.get(...args) ?? null;
    } }; } }; } } };
    const endpoint = async (method, owner, token, data, filter=owner) => {
      const u=new URL('https://test.invalid/rest/v1/cf_state');
      u.searchParams.set('user_id','eq.'+filter);
      u.searchParams.set('select', method==='PATCH'?'updated_at':'data,updated_at');
      if(token)u.searchParams.set('updated_at','eq.'+token);
      const req=new Request(u,{method,...(method==='PATCH'?{body:JSON.stringify({data,updated_at:old}),headers:{'Content-Type':'application/json'}}:{})});
      return (await backend.stateEndpoint(req,env,u,owner,(x,status=200)=>Response.json(x,{status}))).json();
    };
    assert.equal((await endpoint('GET','owner'))[0].updated_at,old);
    const first=await endpoint('PATCH','owner',old,{sessions:[1,2],edit:'phone'});
    assert.equal(first.length,1);
    const version=first[0].updated_at;
    assert.match(version,/\.\d{6}Z$/);
    assert.notEqual(version,old);
    assert.deepEqual(await endpoint('PATCH','owner',old,{sessions:[]}),[]);
    assert.deepEqual(await endpoint('PATCH','other',version,{sessions:[]},'owner'),[]);
    assert.equal((await endpoint('GET','owner'))[0].data.edit,'phone');
    assert.deepEqual((await endpoint('GET','other'))[0].data.sessions,[3]);
    const second=await endpoint('PATCH','owner',version,{sessions:[1,2],edit:'laptop'});
    assert.equal(second.length,1);
    assert.ok(second[0].updated_at>version);
    assert.equal(backend.nextStateVersion('2099-01-01T00:00:00.123999Z'),'2099-01-01T00:00:00.124000Z');
  } finally { db.close(); }
});

function fixture() {
  const begin=html.indexOf('var PUSH_FIRST=0,CF_SYNC_JOB=null');
  const end=html.indexOf('function signOut(){',begin);
  assert.ok(begin>=0&&end>begin,'sync module found');
  const timers=new Map();let id=0,now=100000,marker=false;
  const ctx={ USER:{id:'owner'}, navigator:{onLine:true}, Date:{now:()=>now}, S:{ts:1,sessions:[1,2]}, CLOUD_AT:'v1', DIRTY:true, SYNC_CONFLICT:null,pt:null,
    cfgOk:()=>true, SYNCset(s){ctx.status=s}, setTimeout(fn,delay){timers.set(++id,{fn,delay});return id}, clearTimeout(i){timers.delete(i)}, Math, JSON,
    queuedOffline:()=>marker, queueOfflineSnapshot:async()=>{marker=true}, clearOfflineSnapshot:async()=>{marker=false}, tok:async()=> 'token',
    sig:()=>JSON.stringify(ctx.S), pull:async()=>({data:{ts:1,sessions:[1,2]},updated_at:ctx.CLOUD_AT}), cfMergeIn(r){ctx.CLOUD_AT=r?.updated_at??null},
    pullMeta:async()=>ctx.CLOUD_AT, localHasExtra:()=>false, sweepSoon:async()=>{}, $:()=>({open:false}) };
  runInNewContext(html.slice(begin,end),ctx);
  return {ctx,timers,advance(ms){now+=ms}};
}
const tick=()=>new Promise(r=>setImmediate(r));
test('one flight across save, manual sync and timer; newer edit stays queued', async()=>{
  const {ctx,timers}=fixture(); let release,calls=0;
  ctx.cfWrite=async(_t,snap,seen)=>{calls++;assert.equal(seen,'v1');assert.deepEqual(snap.sessions,[1,2]);await new Promise(r=>release=r);ctx.CLOUD_AT='v2';return true};
  const first=ctx.doPush(),second=ctx.sync(true),third=ctx.doPush();
  assert.equal(first,second);assert.equal(first,third);
  await tick();assert.equal(calls,1);
  ctx.S.ts=2;ctx.S.sessions.push(3);ctx.schedPush();release();await first;
  assert.equal(ctx.DIRTY,true);assert.equal(ctx.queuedOffline(),true);
  assert.ok([...timers.values()].some(t=>t.delay===1000));
  ctx.cfWrite=async(_t,snap,seen)=>{calls++;assert.equal(seen,'v2');assert.deepEqual(snap.sessions,[1,2,3]);ctx.CLOUD_AT='v3';return true};
  await ctx.doPush(true);assert.equal(calls,2);assert.equal(ctx.DIRTY,false);assert.equal(ctx.queuedOffline(),false);assert.equal(ctx.status,'Synced');
});
test('version conflict refreshes and retries with latest token',async()=>{
  const {ctx}=fixture();let calls=0;
  ctx.cfWrite=async(_t,_s,seen)=>{calls++;if(calls===1){assert.equal(seen,'v1');return false}assert.equal(seen,'v2');ctx.CLOUD_AT='v3';return true};
  ctx.pull=async()=>({data:{ts:1,sessions:[1,2]},updated_at:'v2'});
  await ctx.doPush();assert.equal(calls,2);assert.equal(ctx.status,'Synced');
});
test('unchanged version stops hot-loop; exponential backoff and manual retry preserve data',async()=>{
  const {ctx,advance,timers}=fixture();let calls=0;
  ctx.cfWrite=async()=>{calls++;return false};
  await ctx.doPush();assert.equal(calls,1);assert.equal(ctx.DIRTY,true);assert.match(ctx.status,/Cloud version conflict.*15s/);
  assert.ok([...timers.values()].some(t=>t.delay===15000));
  await ctx.sync();await ctx.doPush();assert.equal(calls,1);
  advance(15000);await ctx.doPush();assert.equal(calls,2);assert.match(ctx.status,/30s/);
  ctx.cfWrite=async()=>{calls++;ctx.CLOUD_AT='v2';return true};
  await ctx.doPush(true);assert.equal(calls,3);assert.equal(ctx.status,'Synced');assert.equal(ctx.CF_SYNC_RETRY_AT,0);
});
test('failure on clean pull retries; HTTP status is specific and no dirty flag is invented',async()=>{
  const {ctx,timers}=fixture();ctx.DIRTY=false;
  ctx.pullMeta=async()=>{throw Object.assign(new Error('private response body'),{status:503})};
  await ctx.sync();assert.match(ctx.status,/Server\/database error \(503\).*15s/);
  assert.doesNotMatch(ctx.status,/private response body/);assert.equal(ctx.DIRTY,false);
  assert.ok([...timers.values()].some(t=>t.delay===15000));
});
