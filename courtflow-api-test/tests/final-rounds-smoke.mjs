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
  between('var ALOCK=false;', '/* Every new assignment asks'),
  between('function capOf(', '/* finished + on court'),
  between('function scount()', '/* projected queue position'),
  between('function pstats(', 'function rankCmp('),
  between('var PX=null;', 'function teams('),
  between('function pairKey(', '\n'),
  between('var LOCKW=', 'function lockAdd('),
  between('function autoNextLabel(', 'function upNextHTML(')
].join('\n');

function make(){
  const names=Array.from({length:40},(_,i)=>'P'+String(i+1).padStart(2,'0'));
  const p=Object.fromEntries(names.map((n,i)=>[n,{g:i%2?'W':'M',s:3,r:4-i/100,pa:false,w:4-Math.floor(i/10),l:Math.floor(i/10)}]));
  const S={p,sess:{start:1},size:4,mode:'skill',sep:false,sgr:[[1,3],[4,7]],lk:false,lkp:[],games:[names.slice(28,32),names.slice(32,36),names.slice(36,40)],queue:names.slice(0,28),ct:['any','any','any'],ends:[100,200,300],lineup:[],sched:[],cm:[],hd:[],sc:[],em:[],hist:[],frEnabled:true,frTarget:6,frGames:2,frPolicy:'flexible'};
  // Each player has an independently recorded number of completed games.
  // Synthetic opponents are not roster members and cannot be selected.
  function played(n,w,l){p[n].w=w;p[n].l=l;S.hist=S.hist.filter(m=>m.a[0]!==n);for(let i=0;i<w+l;i++)S.hist.push({a:[n],b:['FixtureOpponent'+n],w:i<w?'A':'B',s:i<w?[11,5]:[5,11]})}
  names.forEach(n=>played(n,p[n].w,p[n].l));
  const context=vm.createContext({S,Set,flat:a=>a.flat(),uq:a=>[...new Set(a)],lnLen:()=>S.lineup.filter(m=>!m.mqh).length,
    avN:()=>S.queue.filter(n=>!p[n].pa).length,
    cmpQ:(a,b)=>S.queue.indexOf(a)-S.queue.indexOf(b),isBeg:n=>p[n].r<1.5,elig:(n,g)=>!!p[n]&&(S.mode==='skill'?g==='o':(g==='b'?p[n].r<1.5:p[n].r>=1.5)),
    sepOn:()=>S.mode==='skill'&&S.sep,sgIn:(n,k)=>p[n].s>=S.sgr[k-1][0]&&p[n].s<=S.sgr[k-1][1],sgList:n=>S.sgr.flatMap((r,i)=>p[n].s>=r[0]&&p[n].s<=r[1]?[i+1]:[]),
    pickBest:parts=>parts.flatMap(x=>x.c.slice(0,x.n)),
    teams:(a,t)=>t==='mixed'?[a[0],a[2],a[1],a[3]]:a,
    skGap:()=>1,rotOn:()=>true,nowMs:()=>123,waitActive:()=>1000,waitStop:()=>{},present:()=>S.queue.concat(S.games.filter(Boolean).flat()),GL:{o:'Open Skill',b:'Beginner'},lineupElig:g=>S.lineup.flatMap((m,i)=>m.grp===g?[i]:[])
  });
  vm.runInContext(functions,context);
  const run=code=>JSON.parse(JSON.stringify(vm.runInContext(code,context)));
  return {S,p,names,played,run};
}
const sorted=m=>m.pl.slice().sort();
test('40 players: top four and next four match dynamically, previews remain disjoint',()=>{
  const {S,names,run}=make(),before=S.queue.slice();
  const r=run('autoUpcoming()');assert.equal(r.length,2);assert.ok(r.every(m=>m.fr===1));
  assert.deepEqual(sorted(r[0]),names.slice(0,4));assert.deepEqual(sorted(r[1]),names.slice(4,8));
  assert.deepEqual(S.queue,before);assert.equal(S.lineup.length,0);
  assert.match(run('autoNextLabel(autoUpcoming()[0],0)'),/Final Round/);
});
test('individual caps and actual completed matches determine eligibility, not assigned games',()=>{
  const {S,p,names,played,run}=make();const n=names[0];
  played(n,3,0);assert.equal(run('finalReady("P01",scount(),finalConfig())'),false);
  p[n].cap=5;assert.equal(run('finalReady("P01",scount(),finalConfig())'),true);
  p[n].cap=3;assert.equal(run('finalReady("P01",scount(),finalConfig())'),false);
  delete p[n].cap;played(n,4,0);assert.equal(run('finalReady("P01",scount(),finalConfig())'),true);
  played(n,5,0);assert.equal(run('finalReady("P01",scount(),finalConfig())'),true);
  played(n,6,0);assert.equal(run('finalReady("P01",scount(),finalConfig())'),false);
  assert.equal(S.p[n].cap,undefined);
});
test('Flexible fills missing ranks from nearest available players; Strict skips incomplete band',()=>{
  const {S,names,run}=make();const n=names[2];S.queue=S.queue.filter(x=>x!==n);
  const moved=S.games[0].pop();S.queue.push(moved);S.games[0].push(n);
  let rows=run('autoUpcoming()');assert.deepEqual(sorted(rows[0]),[names[0],names[1],names[3],names[4]]);
  S.frPolicy='strict';rows=run('autoUpcoming()');assert.deepEqual(sorted(rows[0]),names.slice(4,8));
  S.frPolicy='immediate';rows=run('autoUpcoming()');assert.deepEqual(sorted(rows[0]),[names[0],names[1],names[3],names[4]]);
});
test('late arrivals get normal matches when waiting longest; no final match before threshold',()=>{
  const {S,names,played,run}=make(),early=names.slice(20,24);
  early.forEach(n=>played(n,1,0));S.queue=early.concat(S.queue.filter(n=>!early.includes(n)));
  const r=run('autoUpcoming()');assert.equal(r[0].fr,undefined);assert.deepEqual(sorted(r[0]),early);
  assert.equal(r[1].fr,1);
});
test('Flexible falls back to a normal match if final players alone cannot fill one; Strict waits',()=>{
  const {S,names,played,run}=make();S.queue=names.slice(0,4);played(names[3],1,0);
  assert.equal(run('autoUpcoming()')[0].fr,undefined);
  S.frPolicy='strict';assert.deepEqual(run('autoUpcoming()'),[]);
});
test('Final Round respects paused players, caps, court gender and optional skill separation',()=>{
  const {S,p,names,run}=make();S.ct=['mixed','mixed','mixed'];S.sep=true;
  p[names[0]].pa=true;p[names[1]].cap=4;
  p[names[2]].s=4;p[names[3]].s=4;p[names[4]].s=3;p[names[5]].s=3;
  let rows=run('autoUpcoming()');assert.equal(rows[0].fr,1);
  assert.ok(rows.every(m=>m.pl.every(n=>![names[0],names[1]].includes(n))));
  assert.ok(rows.every(m=>m.pl.slice(0,2).map(n=>p[n].g).sort().join('')==='MW'&&m.pl.slice(2).map(n=>p[n].g).sort().join('')==='MW'));
  assert.ok(rows[0].pl.some(n=>p[n].s===4)&&rows[0].pl.some(n=>p[n].s===3));
  S.frSeparated=true;rows=run('autoUpcoming()');assert.ok(rows.every(m=>new Set(m.pl.map(n=>p[n].s)).size===1));
});
test('locked partners stay together even when other teams would be closer in rank',()=>{
  const {S,names,run}=make();S.lk=true;S.lkp=[[names[0],names[6]]];
  const r=run('autoUpcoming()')[0],a=r.pl.indexOf(names[0]),b=r.pl.indexOf(names[6]);
  assert.ok(a>=0&&b>=0);assert.equal(Math.floor(a/2),Math.floor(b/2));
});
test('announced Final Round stays stable after a result, and assignment records its type',()=>{
  const {S,names,played,run}=make(),r=run('autoUpcoming()');
  const court=S.games[0];S.queue.unshift(...court);S.games[0]=null;played(names[28],5,0);
  assert.deepEqual(run('nextFor("o",0)').pl,r[0].pl);
  assert.equal(run('assignCourt(0,"o",false)').ok,true);assert.equal(S.cm[0].fr,1);
  assert.deepEqual(run('autoUpcoming()')[0],r[1]);
});
test('win percentage first, then wins, score margin and rating; disabled mode and manual plan unchanged',()=>{
  const {S,names,played,run}=make();played(names[0],4,1);played(names[1],4,0);
  assert.equal(run('finalRankRows(["P01","P02"])[0].n'),names[1]);
  S.frEnabled=false;assert.ok(run('autoUpcoming()').every(m=>!m.fr));
  S.frEnabled=true;S.lineup=[{grp:'o',pl:names.slice(0,4)}];
  assert.deepEqual(run('autoUpcoming()'),[]);assert.equal(run('nextFor("o",0)').kind,'lineup');
});

test('Strict uses ranks inside the selected skill group when separation is retained',()=>{
  const {S,p,names,run}=make();S.sep=true;S.frSeparated=true;S.frPolicy='strict';
  names.forEach((n,i)=>p[n].s=i%2?4:3);
  const r=run('autoUpcoming()');
  assert.deepEqual(sorted(r[0]),[names[0],names[2],names[4],names[6]]);
  assert.deepEqual(sorted(r[1]),[names[1],names[3],names[5],names[7]]);
});
test('Final Round team selection uses the real repeat-partner cost',()=>{
  const {S,names,run}=make();
  // Inject a prior doubles pairing only into the real pair-count fixture.
  S.hist.push({a:[names[0],names[1]],b:[names[2],names[3]],w:'A',s:[11,5]});
  const pl=run('finalTeams(["P01","P02","P03","P04"],"any",new Map(finalRankRows(["P01","P02","P03","P04"]).map(r=>[r.n,r])),pairCounts())');
  assert.notEqual(Math.floor(pl.indexOf(names[0])/2),Math.floor(pl.indexOf(names[1])/2));
});
