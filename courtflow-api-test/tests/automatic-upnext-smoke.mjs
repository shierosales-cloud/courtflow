import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const src=readFileSync(new URL('../../public/index.html',import.meta.url),'utf8');
function between(a,b){const x=src.indexOf(a),y=src.indexOf(b,x+1);assert.ok(x>=0&&y>x);return src.slice(x,y)}
const functions=[
  between('function sel(t,only,excluded)', 'function stayPick('),
  between('function okType(', 'function tsel('),
  between('function autoNextMode()', '/* v49: why'),
  between('var ALOCK=false;', '/* Every new assignment asks')
].join('\n');
function make(){
  const names=Array.from({length:24},(_,i)=>'P'+(i+1));
  const p=Object.fromEntries(names.map((n,i)=>[n,{g:i%2?'W':'M',s:3,r:2.5}]));
  const S={p,sess:{start:1},size:4,mode:'skill',sep:false,sgr:[[1,3],[4,7]],lk:false,lkp:[],games:[names.slice(0,4),names.slice(4,8),names.slice(8,12)],queue:names.slice(12),ct:['any','any','any'],ends:[100,200,300],lineup:[],sched:[],cm:[],hd:[],sc:[],em:[],hist:[]};
  const context=vm.createContext({S,Set,flat:a=>a.flat(),uq:a=>[...new Set(a)],lnLen:()=>S.lineup.filter(m=>!m.mqh).length,
    avN:()=>S.queue.filter(n=>!p[n].pa).length,capHit:n=>!!p[n].atCap,scount:()=>({}),
    cmpQ:(a,b)=>S.queue.indexOf(a)-S.queue.indexOf(b),isBeg:n=>p[n].r<1.5,elig:(n,g)=>!!p[n]&&(S.mode==='skill'?g==='o':(g==='b'?p[n].r<1.5:p[n].r>=1.5)),
    sepOn:()=>S.mode==='skill'&&S.sep,sgIn:(n,k)=>p[n].s>=S.sgr[k-1][0]&&p[n].s<=S.sgr[k-1][1],sgList:n=>S.sgr.flatMap((r,i)=>p[n].s>=r[0]&&p[n].s<=r[1]?[i+1]:[]),
    // Deterministic scheduler fixture: exercise real selection filters and court assignment;
    // the unchanged scoring/rotation implementation is not reimplemented here.
    pickBest:parts=>parts.flatMap(x=>x.c.slice(0,x.n)),
    teams:(a,t)=>t==='mixed'?[a[0],a[2],a[1],a[3]]:a,
    skGap:()=>1,rotOn:()=>true,nowMs:()=>123,waitActive:()=>1000,waitStop:()=>{},present:()=>S.queue.concat(S.games.filter(Boolean).flat()),GL:{o:'Open Skill',b:'Beginner'},lineupElig:g=>S.lineup.flatMap((m,i)=>m.grp===g?[i]:[])
  });
  vm.runInContext(functions,context);
  const run=code=>JSON.parse(JSON.stringify(vm.runInContext(code,context)));
  return {S,p,names,run};
}
test('two disjoint matches while all courts are occupied, no queue or lineup mutation',()=>{
  const {S,run}=make();const before=S.queue.slice(),rows=run('autoUpcoming()');
  assert.equal(rows.length,2);assert.equal(new Set(rows.flatMap(m=>m.pl)).size,8);
  assert.ok(rows.every(m=>m.pl.every(n=>before.includes(n))));assert.deepEqual(S.queue,before);assert.equal(S.lineup.length,0);
  assert.deepEqual(run('autoUpcoming()'),rows);
});
test('first announced teams survive court finish and are assigned, then second advances',()=>{
  const {S,run}=make(),rows=run('autoUpcoming()');
  S.queue.unshift(...S.games[0]);S.games[0]=null;
  assert.deepEqual(run('nextFor("o",0)').pl,rows[0].pl);
  const r=run('assignCourt(0,"o",false)');assert.equal(r.ok,true);assert.deepEqual(r.pl,rows[0].pl);
  assert.deepEqual(run('autoUpcoming()')[0].pl,rows[1].pl);assert.equal(run('autoUpcoming()').length,2);
  assert.equal(S.lineup.length,0);
});
test('pause or game cap removes ineligible players; no fabricated match with insufficient players',()=>{
  const {S,p,run}=make(),rows=run('autoUpcoming()');
  p[rows[0].pl[0]].pa=true;p[rows[0].pl[1]].atCap=true;
  const next=run('autoUpcoming()');assert.deepEqual(next[0],rows[1]);
  assert.ok(next.every(m=>m.pl.every(n=>!p[n].pa&&!p[n].atCap)));
  S.queue=S.queue.slice(-4);assert.equal(run('autoUpcoming()').length,1);
  S.queue.pop();assert.equal(run('autoUpcoming()').length,0);
});
test('court types, skill-separated groups and manual lineup priority',()=>{
  const {S,p,run}=make();S.ct=['men','women','mixed'];S.sep=true;
  S.queue.slice(0,8).forEach(n=>p[n].s=4);
  const rows=run('autoUpcoming()');assert.equal(rows.length,2);
  assert.ok(rows.every(m=>m.pl.every(n=>p[n].s===p[m.pl[0]].s)));
  assert.equal(rows[0].t,'men');assert.equal(rows[1].t,'women');
  S.games[1]=null;assert.deepEqual(run('nextFor("o",1)').pl,rows[1].pl);
  S.lineup=[{grp:'o',pl:rows[0].pl}];assert.deepEqual(run('autoUpcoming()'),[]);
  assert.equal(run('nextFor("o",1)').kind,'lineup');
  S.lineup=[];S.hadLineup=true;assert.deepEqual(run('autoUpcoming()'),[]);
  S.hadLineup=false;S.sched=[rows[0].pl];assert.deepEqual(run('autoUpcoming()'),[]);
});
test('singles uses two players per preview; session and settings changes discard stale previews',()=>{
  const {S,run}=make();const before=run('autoUpcoming()');
  S.size=2;S.sess.start=2;const rows=run('autoUpcoming()');
  assert.ok(rows.every(m=>m.pl.length===2));assert.equal(new Set(rows.flatMap(m=>m.pl)).size,4);
  assert.notDeepEqual(rows,before);S.sess=null;assert.deepEqual(run('autoUpcoming()'),[]);assert.equal(S.autoNext,undefined);
});
