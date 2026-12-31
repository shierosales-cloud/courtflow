import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
const html=fs.readFileSync(new URL('../../public/index.html',import.meta.url),'utf8');
const code=html.slice(html.indexOf('/* Club competition engine:'),html.indexOf('/* End club competition UI. */'));
const rest=fs.readFileSync(new URL('../src/rpc/live-feedback.ts',import.meta.url),'utf8');
function ctx(){
  let next=0;const listeners={};
  const c=vm.createContext({S:{p:{Existing:{r:3.45,rh:[{x:1}] }},sessions:[{name:'Open Play'}],sess:null,clubEvents:[]},newCode:()=>String(++next).padStart(12,'0'),cfCopy:x=>JSON.parse(JSON.stringify(x)),listeners,document:{addEventListener(type,fn){(listeners[type]||(listeners[type]=[])).push(fn)}},window:{addEventListener(){}},USER:{id:'owner'},esc:s=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),BASE:{1:1,2:1.5,3:2.5,4:3.5,5:4.5,6:5.5,7:6},fd:()=> 'Test date'});
  vm.runInContext(code,c);
  c.LV={1:'1',2:'2',3:'3',4:'4',5:'5',6:'6',7:'7'};
  for(const [a,b] of [['var VIC=','function vbtn('],['function fmtClock(','function '],['function cfNm(',"document.addEventListener('change'"]]){const i=html.indexOf(a),j=html.indexOf(b,i+a.length);vm.runInContext(html.slice(i,j),c)}
  for(const [a,b] of [['function stars(s){','function starsH(s){'],['function starsH(s){','function '],['function playerAvatar(','function shareControl('],['function cfTrophy3D(','function miCard(']]){const i=html.indexOf(a),j=html.indexOf(b,i+a.length);vm.runInContext(html.slice(i,j),c)}
  vm.runInContext(html.slice(html.indexOf('function parseCSV('),html.indexOf('function downloadCSV(')),c);
  return c;
}
const plain=x=>JSON.parse(JSON.stringify(x));
function fixture(c,n=26,teams=2,size=4,courts=3){
  const e=c.clubCreate('PPG Cup',teams,courts,size);
  for(let t=0;t<teams;t++)for(let i=0;i<n;i++)assert(c.clubAdd(e,{name:'Player '+t+'-'+i,team:e.teams[t].id,level:3,gender:i%2?'M':'W',initial:2.5+(i%4)*.1}));
  e.phase='play';e.auto=false;c.S.clubEvents.push(e);return e;
}
function check(c,e,m){
  assert(m);assert.notEqual(m.ta,m.tb);assert.equal(new Set([...m.a,...m.b]).size,e.size);
  assert(m.a.every(n=>c.clubPlayer(e,n).team===m.ta));assert(m.b.every(n=>c.clubPlayer(e,n).team===m.tb));
}
test('52 players: three courts, two stable disjoint previews, isolated stats and temporary ratings',()=>{
  const c=ctx(),e=fixture(c),before=JSON.stringify([c.S.p,c.S.sessions,c.S.sess]);const first=c.clubUpcoming(e)[0].id;
  assert(c.clubAssign(e,0));assert.equal(e.courts[0].match.id,first);assert(c.clubAssign(e,1));assert(c.clubAssign(e,2));
  const all=[...e.courts.map(x=>x.match),...e.up];assert.equal(all.length,5);all.forEach(m=>check(c,e,m));assert.equal(new Set(all.flatMap(m=>[...m.a,...m.b])).size,20);
  const next=e.up[0].id,played=e.courts[0].match;played.started=1;assert(c.clubResult(e,0,11,6));assert.equal(e.up[0].id,next);
  assert(c.clubAssign(e,0));assert.equal(e.courts[0].match.id,next);
  assert.equal(c.clubStats(e).P.get(played.a[0]).w,1);assert(c.clubStats(e).P.get(played.a[0]).r>c.clubPlayer(e,played.a[0]).initial);
  assert.equal(JSON.stringify([c.S.p,c.S.sessions,c.S.sess]),before);
});
test('mixed categories, skill separation, paused and capped players, strict tolerance',()=>{
  const c=ctx(),e=fixture(c,8);e.courts.forEach(x=>x.type='mixed');e.sep=true;e.flex=false;e.gap=.5;
  e.players[0].on=false;e.players[1].level=5;
  const m=c.clubUpcoming(e)[0];check(c,e,m);
  for(const a of [m.a,m.b])assert.deepEqual([...a.map(n=>c.clubPlayer(e,n).gender)].sort(),['M','W']);
  assert(!m.a.concat(m.b).includes(e.players[0].id));assert(!m.a.concat(m.b).includes(e.players[1].id));
  assert(c.clubAssign(e,0));const x=e.courts[0].match;x.a.concat(x.b).forEach(n=>c.clubPlayer(e,n).cap=1);x.started=1;assert(c.clubResult(e,0,11,7));assert(e.up.every(p=>p.a.concat(p.b).every(n=>!x.a.concat(x.b).includes(n))));
});
test('four clubs rotate opponents and keep partners within teams',()=>{
  const c=ctx(),e=fixture(c,6,4,4,1);
  for(let i=0;i<18;i++){assert(c.clubAssign(e,0));const m=e.courts[0].match;check(c,e,m);m.started=1;assert(c.clubResult(e,0,11,8));}
  const pairs=new Set(e.matches.map(m=>[m.ta,m.tb].sort().join('-')));assert.equal(pairs.size,6);
  assert.equal(c.clubStandings(e).reduce((n,t)=>n+t.w,0),18);assert.equal(c.clubIndividual(e).reduce((n,p)=>n+p.g,0),72);
});
test('strict tolerance refuses mismatch; flexible widening is labeled; balanced selection wins preference',()=>{
  const c=ctx(),e=fixture(c,4,2,4,1);e.flex=false;e.gap=.25;e.players.filter(p=>p.team==='t2').forEach(p=>p.initial=4.5);assert.equal(c.clubUpcoming(e).length,0);
  e.flex=true;assert.equal(c.clubUpcoming(e)[0].balanced,false);e.up=[];e.players.filter(p=>p.team==='t2').forEach(p=>p.initial=2.5);assert.equal(c.clubUpcoming(e)[0].balanced,true);
});
test('singles, manual team assignment, balanced setup, zero games and final rounds',()=>{
  const c=ctx(),e=fixture(c,4,2,2,1);e.phase='setup';assert(c.clubAssignTeams(e,'balance'));assert.equal(e.players.filter(p=>p.team==='t1').length,4);e.phase='play';
  e.target=2;e.final=1;e.capTarget=true;for(let i=0;i<8;i++){assert(c.clubAssign(e,0));const m=e.courts[0].match;check(c,e,m);m.started=1;assert(c.clubResult(e,0,11,6));}
  assert.equal(e.up.length,0);assert(e.matches.some(m=>m.fr===1));assert(c.clubIndividual(e).every(p=>p.g===2));
});
test('score validation, backup ownership and restore validation, history merge',()=>{
  const c=ctx(),e=fixture(c,4);assert(c.clubAssign(e,0));const m=e.courts[0].match;
  assert(!c.clubResult(e,0,11,8));m.started=1;assert(!c.clubResult(e,0,11,11));assert(c.clubResult(e,0,11,8));
  const old=plain(e);e.end=e.start+100;e.phase='done';e.rev=old.rev+1;e.up=[];
  const b={kind:'courtflow-club-competition',version:1,owner:'owner',event:plain(e)};
  assert.throws(()=>c.clubValidateBackup(plain(b),'other'));assert.equal(c.clubValidateBackup(plain(b),'owner').matches.length,1);
  const bad=plain(b);bad.event.matches[0].b[0]=bad.event.matches[0].a[0];assert.throws(()=>c.clubValidateBackup(bad,'owner'));
  assert.equal(c.clubMerge([old],[e])[0].phase,'done');assert.equal(c.clubMerge([e],[old]).length,1);
  c.CLUB_SELECTED='@list';assert.equal(c.clubEvent(),null);
});
test('public live snapshot strips profile ids and private data; SQL authorizes only active owner-scoped shares',()=>{
  const c=ctx(),e=fixture(c,4);e.players[0].profile='PRIVATE_PROFILE_ID';e.share='abcdefgh2345';c.clubUpcoming(e);
  assert(!JSON.stringify(c.clubPublic(e)).includes('PRIVATE_PROFILE_ID'));
  const sql=rest.match(/const LIVE_JOIN = `([\s\S]*?)`;/)[1],db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE cf_live(code TEXT,user_id TEXT,data TEXT); CREATE TABLE cf_state(user_id TEXT,data TEXT)');
  const l=db.prepare('INSERT INTO cf_live VALUES(?,?,?)'),s=db.prepare('INSERT INTO cf_state VALUES(?,?)'),q=db.prepare('SELECT l.code '+sql);
  l.run(e.share,'owner','{}');s.run('owner',JSON.stringify({clubEvents:[e]}));assert.equal(q.get(e.share).code,e.share);
  db.prepare('UPDATE cf_state SET data=?').run(JSON.stringify({clubEvents:[{...e,end:123,phase:'done'}]}));assert.equal(q.get(e.share),undefined);
  db.prepare('UPDATE cf_state SET data=?').run(JSON.stringify({sess:{share:e.share}}));assert.equal(q.get(e.share).code,e.share);
  db.prepare('UPDATE cf_state SET user_id=?').run('other');assert.equal(q.get(e.share),undefined);db.close();
});
test('dashboard renders creation, roster, courts, standings, history and escape malicious live fields',()=>{
  const c=ctx();assert(c.clubDashboard().includes('Create Team Battle'));const e=fixture(c,4);e.phase='setup';assert(c.clubDashboard().includes('Add players'));e.phase='play';for(const v of ['play','roster','standings','history']){c.CLUB_VIEW=v;assert(c.clubDashboard().includes('PPG Cup'))}
  assert(!c.clubStandingsHTML([{name:'<script>',color:'#123456',g:'<img>',w:0,l:0,pf:0,pa:0,pd:0}]).includes('<script>'));
});
test('start action gives visible blocker and starts valid draft without changing Open Play',()=>{
  const c=ctx(),e=fixture(c,4),messages={},before=JSON.stringify([c.S.p,c.S.sessions]);
  c.$=id=>messages[id]||(messages[id]={textContent:''});c.save=()=>{};c.sess=()=>{};c.S.htab='club';e.phase='setup';c.S.sess={name:'Regular Open Play'};
  c.clubAct('start',{dataset:{}});assert.equal(e.phase,'setup');assert.match(messages['#cb-start-msg'].textContent,/End your active Open Play/);
  c.S.sess=null;e.players.forEach(p=>{if(p.team==='t2')p.on=false});c.clubAct('start',{dataset:{}});assert.equal(e.phase,'setup');assert.match(messages['#cb-start-msg'].textContent,/2 active players/);
  e.players.forEach(p=>p.on=true);c.clubAct('start',{dataset:{}});assert.equal(e.phase,'play');assert.equal(c.CLUB_VIEW,'play');assert.equal(e.up.length,2);
  c.clubAct('assign-all',{dataset:{}});assert.equal(e.courts.filter(x=>x.match).length,2);assert.equal(JSON.stringify([c.S.p,c.S.sessions]),before);
});
test('custom star groups cover 1–7, allow overlaps, and keep regular settings separate',()=>{
  const c=ctx(),e=fixture(c,4);c.S.sgr=[[1,3],[4,7]];e.groups=c.clubParseGroups('1-2, 3-4, 5-7');
  assert.deepEqual(plain(e.groups),[[1,2],[3,4],[5,7]]);assert.deepEqual(c.S.sgr,[[1,3],[4,7]]);
  assert.deepEqual(plain(c.clubParseGroups('1,2–4,4-7')),[[1,1],[2,4],[4,7]]);
  for(const bad of ['1-2,5-7','7-1','1-7,1-7','0-7','1-8',''])assert.throws(()=>c.clubParseGroups(bad));
  assert(c.clubGroupsHTML(e).includes('Apply skill groups'));assert(c.clubGroupsHTML(e).includes('1-2, 3-4, 5-7'));
  e.sep=true;assert(c.clubAssign(e,0));const active=JSON.stringify(e.courts[0].match);e.groups=c.clubParseGroups('1-3,4-7');e.up=[];c.clubUpcoming(e);assert.equal(JSON.stringify(e.courts[0].match),active);
});
test('start remains possible when skill separation has no compatible match, with explicit warning',()=>{
  const c=ctx(),e=fixture(c,4);e.phase='setup';e.sep=true;e.players.filter(p=>p.team==='t2').forEach(p=>p.level=5);e.groups=c.clubParseGroups('1-3,4-7');
  const r=c.clubStart(e,false);assert(r.ok);assert.equal(e.phase,'play');assert.equal(e.up.length,0);assert.match(r.message,/no compatible match/);
  e.groups=c.clubParseGroups('1-7');e.up=[];assert(c.clubUpcoming(e).length>0);
});
test('unified session creation and regular/competition navigation use real UI renderers and event handlers',()=>{
  const c=ctx(),nodes=new Map();c.$=s=>{if(!nodes.has(s))nodes.set(s,{innerHTML:'',textContent:'',hidden:false,open:false,showModal(){this.open=true}});return nodes.get(s)};
  c.document.body={classList:{toggle(){}}};c.document.getElementById=id=>c.$('#'+id);
  c.AM='signin';c.SYNC='Synced';c.S.roster=[];c.S.sessions=[];c.S.view='home';c.S.htab='create';c.S.tab='play';c.S.hist=[];c.S.nsn='';c.armed=false;c.postRecapHTML=()=>'';c.sessionBackupActions=()=>'';c.save=()=>{};c.clubLoadDirectory=()=>{};c.liveSweep=()=>{};c.confirm=()=>true;
  vm.runInContext(html.slice(html.indexOf('function tabs(){'),html.indexOf('function endSession(){')),c);
  vm.runInContext(html.slice(html.indexOf('function sess(){'),html.indexOf('function nextGame(c)')),c);
  c.render=()=>{const e=c.clubActive();if(c.S.view==='competition'&&e&&!c.S.sess)c.clubRender(e);else{c.sess();c.tabs()}};
  c.FormData=class{constructor(f){this.values=f.values}get(n){return this.values[n]}getAll(n){return this.values[n]||[]}};
  const click=(a,v,id)=>c.clubAct(a,{dataset:{v,id}});
  const submit=(id,values,dataset={})=>c.listeners.submit[0]({target:{id,dataset,values},preventDefault(){}});
  c.render();assert.match(c.$('#sess').innerHTML,/Regular Session/);assert.match(c.$('#sess').innerHTML,/Team Battle/);assert(!c.$('#htabs').innerHTML.includes('Club Competition'));
  assert.match(c.$('#sess').innerHTML,/data-a="newsess"/);
  click('mode','team');assert.match(c.$('#sess').innerHTML,/id="cb-create"/);
  submit('cb-create',{name:'PPG Cup',teams:'2',courts:'3',size:'4'});
  assert.equal(c.S.view,'competition');assert.equal(c.S.sess,null);
  const e=c.clubActive();assert(e);assert(!c.$('#app').hidden);assert(c.$('#p-play').hidden);assert(!c.$('#cb-session-content').hidden);
  for(const label of ['Current Session','Players','Leaderboard','Ratings','History','Player Pool'])assert(c.$('#tabs').innerHTML.includes(label));
  click('settings');assert(c.$('#sesscfg').open);assert.match(c.$('#settings').innerHTML,/Apply skill groups/);
  submit('cb-groups',{groups:'1-2, 3-4, 5-7'});assert.deepEqual(plain(e.groups),[[1,2],[3,4],[5,7]]);
  const rows=Array.from({length:12},(_,i)=>'Mock '+i+', '+(i%2?'M':'W')+', 3, '+(i<6?1:2)).join('\n');
  submit('cb-bulk',{rows});assert.equal(e.players.length,12);click('start');assert.equal(e.phase,'play');click('assign-all');assert.equal(e.courts.filter(x=>x.match).length,3);
  e.auto=false;c.clubAct('go',{dataset:{i:'0'}});submit('',{a:'11',b:'6'},{cbResult:'0'});assert.equal(e.matches.length,1);
  click('view','standings');assert.match(c.$('#cb-session-content').innerHTML,/Team standings/);
  click('view','ratings');assert.match(c.$('#cb-session-content').innerHTML,/Player Ratings/);assert.match(c.$('#cb-session-content').innerHTML,/Change/);
  click('home');assert.equal(c.S.view,'home');assert.match(c.$('#sess').innerHTML,/Resume Session/);click('resume');assert.equal(c.S.view,'competition');
  e.courts.forEach((x,i)=>{if(x.match)c.clubAct('return',{dataset:{i:String(i)}})});click('end');assert.equal(e.phase,'done');assert.equal(c.S.view,'home');assert.equal(c.S.htab,'prev');
  assert.equal(c.S.sessions.length,0);assert.equal(c.S.p.Existing.r,3.45);assert.match(c.$('#sess').innerHTML,/PPG Cup/);
  click('list');assert.match(c.$('#sess').innerHTML,/Team Battle sessions/);click('open',undefined,e.id);assert.match(c.$('#sess').innerHTML,/PPG Cup/);
  c.S.htab='create';c.S.sess={name:'Ordinary open play',start:1};c.S.view='session';c.S.tab='play';c.CLUB_SELECTED='@list';c.tabs();assert(c.$('#cb-session-content').hidden);assert(!c.$('#p-play').hidden);assert.match(c.$('#tabs').innerHTML,/data-a="tab"/);assert.match(c.$('#sesshead').innerHTML,/Ordinary open play/);
});
test('Team Battle report has independent filters, event-only ratings, safe names and the correct share target',()=>{
  const c=ctx(),e=fixture(c,5);c.S.view='competition';c.CLUB_VIEW='standings';
  e.teams[0].name='PPG <West> & visiting players';e.teams[1].color='#e5d124';
  assert(!c.clubDashboard().includes('podium-card first'));
  assert.match(c.clubDashboard(),/data-club="image" disabled/);
  assert(c.clubAssign(e,0));const m=e.courts[0].match;m.started=1;assert(c.clubResult(e,0,11,6));
  const html=c.clubDashboard();assert.match(html,/Team standings/);assert.match(html,/podium-card first/);assert.match(html,/Head-to-head/);assert.match(html,/Category results/);assert.match(html,/PPG &lt;West&gt; &amp; visiting players/);assert(!html.includes('PPG <West>'));
  c.render=()=>{};c.clubAct('leader-filter',{dataset:{v:'women'}});assert.equal(c.CLUB_LB_MODE,'women');assert.match(c.clubDashboard(),/Women’s Leaderboard/);assert(!c.clubDashboard().includes('Head-to-head'));
  let shot;c.exportPanelShot=(...args)=>shot=args;c.clubAct('image',{dataset:{}});assert.equal(shot[0],'cb-battle-share');assert.match(shot[1],/Women’s Leaderboard/);assert(!shot[2].ratings);assert.equal(shot[2].sessionName,e.name);
  c.CLUB_VIEW='ratings';assert.match(c.clubDashboard(),/Most Improved/);assert.match(c.clubDashboard(),/Open Play ratings/);assert.match(c.clubDashboard(),/Prev/);assert.match(c.clubDashboard(),/Now/);
  c.clubAct('rating-filter',{dataset:{v:'men'}});assert.equal(c.CLUB_LB_MODE,'women');assert.equal(c.CLUB_RATING_MODE,'men');assert.match(c.clubDashboard(),/Men’s Ratings/);c.clubAct('image',{dataset:{}});assert.match(shot[1],/Men’s Ratings/);assert(shot[2].ratings);assert(!shot[2].team);
  assert.equal(c.S.p.Existing.r,3.45);assert.equal(c.S.sessions.length,1);assert(!c.clubCreateModeHTML().includes('Team Competition'));assert.match(c.clubCreateModeHTML(),/Team Battle/);
});
test('battle share template uses fitted rating columns, event labels, colored teams and full two-team podium',()=>{
  const c=ctx();c.clubName=()=> 'Pickleball Playground';
  c.document.createElement=()=>({getContext:()=>({font:'',measureText(t){return {width:String(t).length*(parseInt(this.font.match(/(\d+)px/)?.[1]||'16')*.57)}}})});
  vm.runInContext(html.slice(html.indexOf('function svgTextSafe('),html.indexOf('function shareSVGToPNG(')),c);
  const cell=(t,color)=>({textContent:t,childNodes:[{nodeType:3,textContent:t}],querySelector:()=>null,querySelectorAll:()=>[],getAttribute:k=>k==='data-battle-color'?color:null});
  const mk=(headers,values,cards,mi=[])=>{
    const td=values.map(v=>v.map((s,i)=>cell(s,i===2?'#e5d124':null))),trs=td.map(x=>({querySelectorAll:()=>x,querySelector:s=>s==='td.rplayer'?x[1]:null}));
    let table={closest:()=>null,querySelectorAll:s=>s==='tbody tr'?trs:headers.map(s=>cell(s))};
    return {querySelector:s=>s==='table'?table:null,querySelectorAll:s=>s==='.podium-card'?cards:s==='.mi-card'?mi:[]};
  };
  const card=(name,role,color)=>({classList:{contains:s=>s===role},info:{name,badge:'Leading team',metrics:'12 Games · 8 Won · 4 Lost',photo:'',starN:0},getAttribute:()=>color});
  const svg=c.buildShareCardSVG(mk(['#','Team','Games','Won','Lost','Win %','PF','PA','+/-'],[['1','Very long team name with & characters','12','8','4','67%','132','101','+31'],['2','Team 2','12','4','8','33%','101','132','-31']],[card('Very long team name with & characters','first','#e5d124'),card('Team 2','second','#102d3b')]),'Team Battle · Team Standings','12/30/2026','An especially long custom session name used to verify the layout',{battle:true,team:true});
  assert.match(svg,/TEAM STANDINGS/);assert.match(svg,/Team Battle · Team Standings/);assert.match(svg,/#e5d124/);assert.match(svg,/8 Won/);assert.match(svg,/\+31/);assert(!svg.includes('NaN'));assert.match(svg,/width="1080"/);
  const mi={querySelector(s){return ({'.pname':cell('Long player name with ampersand & tag'),'.stars':{getAttribute:()=>7},'.pbadge':cell('Most Improved · A very long team name'),'.pmetrics':cell('+0.52 rating · 6W–1L'),'.mi-cur b':cell('3.02'),'.mi-prev b':cell('2.50'),'.mi-prev small':cell('Prev'),'.mi-cur small':cell('Now')})[s]||null}};
  const rating=c.buildShareCardSVG(mk(['#','Player','Team','W–L','Prev','Now','Change'],[['1','Long player name with ampersand & tag','A very long team name','6–1','2.50','3.02','+0.52'],['2','Second player','Other team','1–6','3.50','3.18','−0.32']],[],[mi]),'Team Battle · Overall Ratings','12/30/2026','PPG Battle',{battle:true,ratings:true});
  assert.match(rating,/PLAYER RATINGS/);assert.match(rating,/MOST IMPROVED/);assert.match(rating,/Open Play ratings are unchanged/);assert.match(rating,/\+0.52/);assert.match(rating,/−0.32/);assert.match(rating,/#C23B3B/);assert.match(rating,/#16834A/);assert(!rating.includes('NaN'));assert(!rating.includes('SESSION STANDINGS'));
});
test('Team Battle uses regular court controls, score entry, status clock and speaker announcements',()=>{
  const c=ctx(),e=fixture(c,8);c.S.view='competition';c.CLUB_VIEW='play';c.clubTouch=()=>{};c.confirm=()=>true;let msg='';c.clubInfo=x=>msg=x;
  const spoken=[];c.speak=x=>spoken.push(x);
  let h=c.clubDashboard();assert.match(h,/court cb-court/);assert.match(h,/surf empty/);assert.match(h,/Use Court/);
  assert.match(h,/unx cb-upnext|Up Next/);assert(!h.includes('Enable live view'));assert(!h.includes('Copy live link'));
  assert(c.clubAssign(e,0));const m=e.courts[0].match;h=c.clubDashboard();
  assert.match(h,/court cb-court held/);assert.match(h,/class="mu"/);assert.match(h,/class="mt a cb-court-team"/);assert.match(h,/class="vbtn" data-club="announce"/);assert.match(h,/aria-label="Announce the match on Court 1"/);assert.match(h,/Start Game/);assert(!h.includes('>Announce</button>'));
  c.clubAct('announce',{dataset:{i:'0'}});c.clubAct('announce-up',{dataset:{i:'0'}});
  assert.match(spoken[0],/^Court 1\./);assert.match(spoken[0],/Please proceed to court 1/);assert.match(spoken[1],/^Up-next/);
  c.clubAct('go',{dataset:{i:'0'}});assert(m.started>0);const started=m.started;c.clubAct('go',{dataset:{i:'0'}});assert.equal(m.started,started);
  h=c.clubDashboard();assert.match(h,/class="tu" data-start=/);assert.match(h,/name="winner" value="A"/);assert.match(h,/name="winner" value="B"/);assert.match(h,/name="a" data-cb-score="a"/);
  c.FormData=class{constructor(f){this.values=f.values}get(n){return this.values[n]}};
  const f={id:'',dataset:{cbResult:'0',cbMatch:m.id},values:{a:'11',b:'7'}},submit=(winner)=>c.listeners.submit[0]({target:f,submitter:{value:winner},preventDefault(){}});
  c.listeners.input[0]({target:{dataset:{cbScore:'a'},value:'11',closest:()=>f}});assert.match(c.clubDashboard(),/data-cb-score="a" value="11"/);
  submit('B');assert.equal(e.matches.length,0);assert.match(msg,/higher score/);
  f.dataset.cbMatch='wrong';submit('A');assert.equal(e.matches.length,0);assert.match(msg,/court has changed/);
  f.dataset.cbMatch=m.id;submit('A');assert.equal(e.matches.length,1);assert.equal(e.matches[0].w,'A');assert.equal(c.CLUB_SCORE_DRAFTS.size,0);
  const nodes=new Map();c.$=s=>{if(!nodes.has(s))nodes.set(s,{innerHTML:'',hidden:false,textContent:''});return nodes.get(s)};
  c.clubLiveDraw(c.clubPublic(e));const viewer=c.$('#p-courts').innerHTML;assert.match(viewer,/court cb-court/);assert.match(viewer,/unx cb-upnext/);assert(!viewer.includes('data-club="announce"'));assert(!viewer.includes('data-cb-score'));assert(!viewer.includes('Use Court'));
});
test('Team Battle monitor opens the same live dialog without auto-sharing; start, QR, copy and stop use the event state only',async()=>{
  const c=ctx(),e=fixture(c,4);c.S.view='competition';c.CLUB_VIEW='play';
  const nodes=new Map();c.$=s=>{if(!nodes.has(s))nodes.set(s,{innerHTML:'',textContent:'',open:false,showModal(){this.open=true},close(){this.open=false}});return nodes.get(s)};
  c.document.title='';c.cfgOk=()=>true;c.navigator={onLine:true,clipboard:{writeText:async u=>{c.copied=u}},share:async()=>{}};c.QR={svg:u=>'<svg data-url="'+u+'"></svg>'};c.liveUrl=x=>'https://example.invalid/?live='+x;
  c.clubTouch=x=>{x.rev++;};c.lq=fn=>Promise.resolve().then(fn);c.tok=()=>Promise.resolve('token');c.livePut=async(code,snap)=>{c.published={code,snap}};c.doPush=async()=>{c.pushes=(c.pushes||0)+1};c.liveSweep=async()=>{c.sweeps=(c.sweeps||0)+1};c.DIRTY=false;c.clearTimeout=()=>{};c.setTimeout=()=>1;
  vm.runInContext(html.slice(html.indexOf('function smsg('),html.indexOf('function vt(')),c);
  assert.match(c.clubSessionHeader(e),/sess-live-btn" data-sh="open" data-sharing="false"/);
  const dialogClick=(v)=>c.listeners.click.at(-1)({target:{closest:()=>({dataset:{sh:v}})}});
  dialogClick('open');assert(c.$('#sdlg').open);assert.match(c.$('#sbody').innerHTML,/Start Sharing/);assert(!e.share);assert(!c.published);assert(!c.pushes);
  c.navigator.onLine=false;await c.startShare({});assert(!e.share);assert.match(c.$('#smsg').textContent,/internet connection/);c.navigator.onLine=true;
  assert(await c.startShare({}));assert(e.share);assert.equal(c.published.code,e.share);assert.equal(c.published.snap.club,1);assert.equal(c.S.sess,null);assert.match(c.clubSessionHeader(e),/data-sharing="true"/);assert.match(c.$('#sbody').innerHTML,/Copy Link/);assert.match(c.$('#sbody').innerHTML,/Stop Sharing/);assert.match(c.$('#sbody').innerHTML,/data-url=/);
  dialogClick('copy');await Promise.resolve();assert.equal(c.copied,c.liveUrl(e.share));
  await c.clubStopSharing(e);assert(!e.share);assert.match(c.$('#sbody').innerHTML,/Start Sharing/);assert.match(c.$('#smsg').textContent,/Sharing stopped/);assert.equal(c.S.sess,null);assert(c.pushes>=2);assert(c.sweeps>=2);
  c.S.sess={name:'Ordinary',share:'regular-code'};c.S.view='session';c.shareUI();assert.match(c.$('#sbody').innerHTML,/regular-code/);assert.equal(c.liveShareContext().battle,false);
});
test('full-roster auto draft balances 52 players, ratings and gender without touching Open Play',()=>{
  const c=ctx(),e=c.clubCreate('Draft',2,3,4);
  const regular=JSON.stringify(c.S.p);
  for(let i=0;i<52;i++)assert(c.clubAdd(e,{name:'P'+i,team:'t1',gender:i<33?'M':'W',level:1+i%6,initial:1.25+(i%6)*.8+(i%3)*.1}));
  const snapshot=JSON.stringify(e),plan=c.clubDraftPlan(e);assert.equal(JSON.stringify(e),snapshot);assert.equal(new Set(plan.map(p=>p.id)).size,52);
  assert(c.clubAssignTeams(e,'balance'));const a=plain(c.clubDraftSummary(e));
  assert.deepEqual(a.map(t=>t.count),[26,26]);assert(Math.abs(a[0].men-a[1].men)<=1);assert(Math.abs(a[0].women-a[1].women)<=1);
  assert(Math.abs(a[0].average-a[1].average)<.1);assert(a[0].levels.every((n,i)=>Math.abs(n-a[1].levels[i])<=1));
  assert.equal(JSON.stringify(c.S.p),regular);assert.deepEqual(plain(c.clubDraftPlan(e)),plain(plan));
  e.phase='play';const done=JSON.stringify(e);assert(!c.clubAssignTeams(e,'balance'));assert.equal(JSON.stringify(e),done);
});
test('uneven rosters and 4 or 6 teams preserve equal-size and gender quotas up to the 160-player cap',()=>{
  const c=ctx();
  for(const [n,teams] of [[53,2],[41,4],[160,6],[3,6]]){
    const e=c.clubCreate('Draft',teams,3,4);
    for(let i=0;i<n;i++)assert(c.clubAdd(e,{name:'P'+i,team:'t1',gender:i%7<4?'M':i%7<6?'W':'',level:1+i%7,initial:1+(i%31)/7}));
    assert(c.clubAssignTeams(e,'balance'));const a=plain(c.clubDraftSummary(e));
    for(const k of ['count','men','women','unknown'])assert(Math.max(...a.map(t=>t[k]))-Math.min(...a.map(t=>t[k]))<=1,k);
    assert.equal(a.reduce((sum,t)=>sum+t.count,0),n);
    if(n===160){const before=JSON.stringify(e);assert(!c.clubDraftAdd(e,[{name:'Overflow',level:3,initial:2.5}]).ok);assert.equal(JSON.stringify(e),before)}
  }
});
test('roster paste, directory selection, duplicate checking, manual edits and setup-only draft controls',()=>{
  const c=ctx(),e=c.clubCreate('Draft',2,3,4);c.S.clubEvents=[e];c.S.view='competition';c.CLUB_VIEW='roster';c.CLUB_DIR_OWNER='owner';
  c.CLUB_DIRECTORY=[{id:'one',display_name:'Existing',gender:'M',level:3},{id:'two',display_name:'Bien',gender:'W',level:2},{id:'three',display_name:'Ymann',gender:'M',level:3}];
  c.S.p.Existing.profileId='one';c.S.p.Bien={r:1.65,s:2,profileId:'two'};c.S.p.Ymann={r:2.64,s:3,profileId:'three'};
  c.clubTouch=()=>{};c.clubInfo=m=>c.CLUB_MSG=m;c.confirm=()=>true;
  c.FormData=class{constructor(f){this.v=f.values}get(k){return this.v[k]}getAll(k){return this.v[k]||[]}};
  const submit=(id,values)=>c.listeners.submit[0]({target:{id,values,dataset:{}},preventDefault(){}});
  const h=c.clubDashboard();assert.match(h,/Paste full roster &amp; auto-balance/);assert.match(h,/Automatic balanced draft/);assert.match(h,/Select all available/);
  const options=[{selected:false},{selected:false}];c.clubAct('select-all-profiles',{dataset:{},closest:()=>({querySelector:()=>({options})})});assert(options.every(x=>x.selected));
  const before=JSON.stringify(e);submit('cb-bulk-auto',{rows:'Existing\nUnknown'});assert.equal(JSON.stringify(e),before);assert.match(c.CLUB_MSG,/Nothing imported/);
  submit('cb-bulk-auto',{rows:'Name,Gender,Stars,Rating\nExisting\nBien\nBien\nGuest Alex,M,3,2.70\nGuest Sam,W,2'});assert.equal(e.players.length,4);assert.match(c.CLUB_MSG,/1 duplicates skipped/);
  assert.equal(e.players.find(p=>p.name==='Existing').initial,3.45);assert.equal(e.players.find(p=>p.name==='Bien').initial,1.65);assert.equal(e.players.find(p=>p.name==='Guest Alex').initial,2.7);assert.equal(e.players.find(p=>p.name==='Guest Sam').initial,1.5);
  submit('cb-profiles',{profiles:['three'],team:'@auto'});assert.equal(e.players.length,5);assert.equal(e.players.find(p=>p.name==='Ymann').initial,2.64);
  assert.match(c.clubDashboard(),/Rating average gap/);assert.match(c.clubDashboard(),/Auto-balance all players/);
  const p=e.players[0],other=p.team==='t1'?'t2':'t1';c.listeners.change[0]({target:{dataset:{cbPlayer:'team',id:p.id},value:other}});assert.equal(p.team,other);
  c.clubAct('balance',{dataset:{}});assert(Math.abs(c.clubDraftSummary(e)[0].count-c.clubDraftSummary(e)[1].count)<=1);
  e.phase='play';assert(!c.clubDashboard().includes('Automatic balanced draft'));assert(!c.clubDashboard().includes('Auto-balance all players'));const saved=JSON.stringify(e);submit('cb-bulk-auto',{rows:'New,M,3'});assert.equal(JSON.stringify(e),saved);
});
test('Team Battle creation uses a dedicated responsive form and star icons in player controls',()=>{
  const c=ctx();c.CLUB_CREATE_MODE='team';
  const form=c.clubCreateForm(),mode=c.clubCreateModeHTML();
  assert.match(form,/id="cb-create" class="cb-create-form"/);
  assert.match(form,/class="cb-create-fields"/);
  assert.match(form,/class="lb big" type="submit">Create Session/);
  assert.match(mode,/class="seg cb-create-mode"/);assert.match(mode,/data-v="team" aria-pressed="true"/);
  for(const field of ['name','teams','courts','size'])assert.match(form,new RegExp('name="'+field+'"'));
  const e=fixture(c,4);e.phase='setup';e.players[0].level=2;c.S.view='competition';c.CLUB_VIEW='roster';c.CLUB_DIR_OWNER='owner';
  c.CLUB_DIRECTORY=[{id:'example',display_name:'Guest Choice',gender:'W',level:2}];
  const setup=c.clubDashboard();
  assert.match(setup,/value="2" selected>⭐⭐<\/option>/);
  assert.match(setup,/Guest Choice · ⭐⭐ · 1.50/);
  assert.match(setup,/class="cb-skill-select"/);
  assert.doesNotMatch(setup,/>[1-7] stars<\/option>/);
  e.phase='play';const active=c.clubDashboard();
  assert.match(active,/<span class="stars" data-n="2"[^>]*>⭐⭐<\/span>/);
  assert.doesNotMatch(active,/>2 stars<\/td>/);
});
test('active Team Battle branding edits preserve matches, queued previews, roster, ratings and historical results',()=>{
  const c=ctx(),e=fixture(c,8);c.S.view='competition';c.CLUB_VIEW='play';c.clubInfo=m=>c.CLUB_MSG=m;
  assert(c.clubAssign(e,0));let m=e.courts[0].match;m.started=1;assert(c.clubResult(e,0,11,7));assert(c.clubAssign(e,0));
  const immutable=()=>JSON.stringify([e.players,e.matches,e.courts,e.up,c.S.p,[...c.clubStats(e).P],c.clubStats(e).T.size]);
  const before=immutable(),id=e.teams[0].id;let saves=0,publishes=0,renders=0;
  e.share='code';c.save=()=>saves++;c.clubSchedule=()=>publishes++;c.render=()=>renders++;c.clubUpcoming=()=>{throw Error('Branding must not regenerate the lineup')};
  const change=(field,value)=>c.listeners.change[0]({target:{dataset:{cbTeam:field,id},value}});
  const settings=c.clubSettingsHTML(e);for(const k of ['name','color','captain','logo'])assert.match(settings,new RegExp('data-cb-team="'+k+'"'));
  assert.match(settings,/data-cb-setting="size" disabled/);
  change('name','PPG Blue');change('color','#0044aa');change('captain','Shie');
  assert.equal(e.teams[0].name,'PPG Blue');assert.equal(e.teams[0].color,'#0044aa');assert.equal(e.teams[0].captain,'Shie');
  assert.equal(immutable(),before);assert.equal(saves,3);assert.equal(renders,3);assert.equal(publishes,3);assert(c.clubPublic(e).teams.some(t=>t.name==='PPG Blue'));
  c.listeners.change[0]({target:{dataset:{cbPlayer:'team',id:e.players[0].id},value:e.teams[1].id}});assert.equal(immutable(),before);assert.equal(saves,3);
  e.end=123;e.phase='done';assert(!c.clubSettingsHTML(e).includes('data-cb-team="logo"'));change('name','Forbidden');assert.equal(e.teams[0].name,'PPG Blue');
});
test('active logo upload, validation, replacement, removal and stale upload isolation',()=>{
  const c=ctx(),e=fixture(c,4);c.S.view='competition';const team=e.teams[0],other=e.teams[1],pending=[],released=[];let touches=0;
  c.clubInfo=m=>c.CLUB_MSG=m;c.clubTouch=(a,branding)=>{assert.equal(a,e);assert.equal(branding,true);touches++};
  c.Image=class{constructor(){this.width=800;this.height=400;pending.push(this)}};
  c.URL={createObjectURL:f=>'blob:'+f.name,revokeObjectURL:u=>released.push(u)};
  let data='data:image/webp;base64,YWJj';
  c.document.createElement=()=>({getContext:()=>({drawImage(){}}),toDataURL:()=>data});
  const upload=(id,name,type='image/png',size=100)=>c.listeners.change[0]({target:{dataset:{cbTeam:'logo',id},files:[{name,type,size}]}});
  upload(team.id,'large.png','image/png',5000001);assert.equal(pending.length,0);assert.match(c.CLUB_MSG,/5 MB/);
  upload(team.id,'bad.svg','image/svg+xml');assert.equal(pending.length,0);
  upload(team.id,'old.png');upload(team.id,'new.png');pending[0].onload();assert(!team.logo);assert.equal(touches,0);pending[1].onload();assert.equal(team.logo,data);assert.equal(touches,1);
  assert.match(c.clubSettingsHTML(e),/Remove logo/);assert.match(c.clubSettingsHTML(e),/data:image\/webp;base64,YWJj/);
  upload(other.id,'other.png');data='data:image/webp;base64,ZGVm';pending[2].onload();assert.equal(other.logo,data);assert.equal(touches,2);
  upload(team.id,'late.png');c.clubAct('remove-logo',{dataset:{id:team.id}});pending[3].onload();assert.equal(team.logo,'');assert.equal(other.logo,data);assert.equal(touches,3);
  upload(team.id,'bad-file.png');pending[4].onerror();assert.match(c.CLUB_MSG,/Invalid team logo/);
  upload(team.id,'ended.png');e.phase='done';e.end=123;pending[5].onload();assert.equal(team.logo,'');assert.equal(touches,3);
  assert.equal(released.length,6);
});
