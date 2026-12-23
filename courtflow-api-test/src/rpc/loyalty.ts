import { AuthError, requireOrganizer, type FirebaseEnv } from "../auth/firebase";

type Data = Record<string, unknown>;
type Reply = (data: unknown, status?: number) => Response;
const endpoints = new Set([
  "cf_get_my_loyalty_program","cf_get_my_loyalty_members","cf_get_my_vouchers",
  "cf_save_loyalty_program","cf_organizer_enroll_player_loyalty",
  "cf_organizer_unenroll_player_loyalty","cf_set_loyalty_membership_type",
  "cf_award_session_loyalty_stamps","cf_issue_session_vouchers",
  "cf_organizer_issue_voucher","cf_set_voucher_status","cf_redeem_loyalty_reward",
]);
const awards = ["top_overall","top_men","top_women","most_improved"];
const now = () => new Date().toISOString().replace(/Z$/, "000Z");
const expires = (days: number) => days === 0 ? null : new Date(Date.now()+days*86400000).toISOString().replace(/Z$/, "000Z");
const random = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)),v=>v.toString(16).padStart(2,"0")).join("");
const voucherCode = () => "V"+random(6).slice(0,11).toUpperCase();
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const sqlUUID = "lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',(random() & 3)+1,1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))";
function fail(status: number, message: string): never { throw new AuthError(status,message); }
function obj(v: unknown): Data { return v && typeof v==="object" && !Array.isArray(v) ? v as Data : {}; }
function isObject(v: unknown): v is Data { return !!v && typeof v==="object" && !Array.isArray(v); }
function str(v: unknown): string { return v == null ? "" : typeof v==="string" ? v : String(v); }
function id(v: unknown): string { const s=str(v); if(!uuidPattern.test(s)) fail(400,"Invalid identifier"); return s.toLowerCase(); }
function cut(s: string,n:number): string { return Array.from(s).slice(0,n).join(""); }
function int(v: unknown, digits: number): number | null { const s=str(v); return new RegExp("^\\d{1,"+digits+"}$").test(s)?Number(s):null; }
function membership(v: unknown): string|null { if(v===null) return null; if(!["founding","monthly","pay-per-play"].includes(str(v))) fail(400,"Invalid membership type"); return str(v); }
function session(d:Data):string { const s=str(d.p_session_key); if(!s.trim()||s.length>1000) fail(400,"Missing or invalid session reference"); return s; }
function expiryDays(vo:Data):number { return Math.min(int(vo.expiryDays,3)??30,365); }
async function body(req:Request):Promise<Data>{
  const max=250000; if(Number(req.headers.get("Content-Length")||0)>max) fail(413,"Request too large");
  const reader=req.body?.getReader(); if(!reader) return {};
  let bytes=0,s=""; const decoder=new TextDecoder("utf-8",{fatal:true});
  try { for(;;){const r=await reader.read(); if(r.done)break; bytes+=r.value.byteLength;if(bytes>max){await reader.cancel();fail(413,"Request too large");}s+=decoder.decode(r.value,{stream:true});} s+=decoder.decode(); const d=s.trim()?JSON.parse(s):{};if(!isObject(d))fail(400,"Invalid request");return d; }
  catch(e){if(e instanceof AuthError)throw e;fail(400,"Invalid request");}
}
interface Program { id:string; is_active:number; stamp_target:number; config:string; updated_at:string }
async function program(env:FirebaseEnv,owner:string):Promise<Program|null> {
  return env.DB.prepare("SELECT id,is_active,stamp_target,config,updated_at FROM cf_loyalty_programs WHERE owner_id=?").bind(owner).first<Program>();
}
function outputProgram(p:Program){return {...p,is_active:!!p.is_active,config:JSON.parse(p.config)};}
async function voucherSettings(env:FirebaseEnv,owner:string):Promise<Data>{const p=await program(env,owner);return p?obj(obj(JSON.parse(p.config)).vouchers):{};}
async function saveProgram(env:FirebaseEnv,owner:string,d:Data){
  if(!isObject(d.p_config))fail(400,"Invalid card design");
  const c={...d.p_config};
  for(const [k,n,message] of [["programName",60,"Program name"],["subtitle",100,"Subtitle"],["welcomeMessage",240,"Welcome message"],["rewardTitle",100,"Reward title"]] as const){
    if(Array.from(str(c[k])).length>n)fail(400,message+" is too long");
  }
  const target=str(c.stampTarget)===""?10:int(c.stampTarget,2);
  if(target===null||target<3||target>20)fail(400,"Stamps needed for a reward must be a whole number from 3 to 20");
  if("vouchers" in c&&!isObject(c.vouchers))fail(400,"Invalid voucher settings");
  for(const a of awards)if(Array.from(str(obj(obj(obj(c.vouchers).awards)[a]).label)).length>40)fail(400,"Voucher reward names must be 40 characters or fewer");
  c.stampTarget=target;
  const config=JSON.stringify(c);if(new TextEncoder().encode(config).length>100000)fail(400,"Card settings are too large");
  if(d.p_is_active!=null&&typeof d.p_is_active!=="boolean")fail(400,"Invalid activation status");
  const active=d.p_is_active===true;
  const r=await env.DB.prepare(`INSERT INTO cf_loyalty_programs(id,owner_id,is_active,stamp_target,config,updated_at)
    VALUES (?,?,?,?,?,?) ON CONFLICT(owner_id) DO UPDATE SET is_active=excluded.is_active,stamp_target=excluded.stamp_target,config=excluded.config,updated_at=excluded.updated_at RETURNING id`)
    .bind(crypto.randomUUID(),owner,active?1:0,target,config,now()).first<{id:string}>();
  return {id:r?.id,is_active:active,stamp_target:target,config:c};
}
async function members(env:FirebaseEnv,owner:string){
  return (await env.DB.prepare(`SELECT m.id AS member_id,m.player_profile_id,p.display_name AS player_name,m.card_number,m.status,m.membership_type,
    m.total_stamps,min(max(m.total_stamps-m.cycle_start,0),pr.stamp_target) AS progress,pr.stamp_target,
    (SELECT count(*) FROM cf_loyalty_rewards r WHERE r.member_id=m.id AND r.owner_id=m.owner_id) AS total_rewards,
    (SELECT count(*) FROM cf_loyalty_rewards r WHERE r.member_id=m.id AND r.owner_id=m.owner_id AND r.status='available') AS available_rewards,m.enrolled_at
    FROM cf_loyalty_members m JOIN cf_player_profiles p ON p.id=m.player_profile_id AND p.owner_id=m.owner_id
    JOIN cf_loyalty_programs pr ON pr.id=m.program_id AND pr.owner_id=m.owner_id WHERE m.owner_id=? ORDER BY p.display_name`).bind(owner).all()).results;
}
async function vouchers(env:FirebaseEnv,owner:string){
  return (await env.DB.prepare(`SELECT v.id,v.player_profile_id,p.display_name AS player_name,v.award_type,v.label,v.session_name,v.redemption_code AS code,
    CASE WHEN v.status='available' AND v.expires_at IS NOT NULL AND v.expires_at<? THEN 'expired' ELSE v.status END AS status,
    v.issued_at,v.expires_at,v.redeemed_at FROM cf_loyalty_vouchers v JOIN cf_player_profiles p ON p.id=v.player_profile_id AND p.owner_id=v.owner_id
    WHERE v.owner_id=? AND v.deleted_at IS NULL ORDER BY v.issued_at DESC LIMIT 200`).bind(now(),owner).all()).results;
}
async function enroll(env:FirebaseEnv,owner:string,d:Data){
  const player=id(d.p_player_id),type=membership(d.p_membership_type===undefined?"pay-per-play":d.p_membership_type);
  const p=await env.DB.prepare("SELECT id FROM cf_player_profiles WHERE id=? AND owner_id=?").bind(player,owner).first();
  if(!p)fail(404,"Player profile not found or access denied");
  const memberId=crypto.randomUUID(), card="CF-"+random(5).toUpperCase(), hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(random(32)))),v=>v.toString(16).padStart(2,"0")).join("");
  const r=await env.DB.prepare(`INSERT INTO cf_loyalty_members(id,owner_id,program_id,player_profile_id,card_number,card_token_hash,status,consent_source,membership_type)
    SELECT ?1,p.owner_id,pr.id,p.id,?2,?3,'active','organizer',?4 FROM cf_player_profiles p JOIN cf_loyalty_programs pr ON pr.owner_id=p.owner_id AND pr.is_active=1
    WHERE p.id=?5 AND p.owner_id=?6 ON CONFLICT(program_id,player_profile_id) DO UPDATE SET status='active',membership_type=coalesce(excluded.membership_type,cf_loyalty_members.membership_type),updated_at=?7
    WHERE cf_loyalty_members.owner_id=excluded.owner_id RETURNING id,card_number`)
    .bind(memberId,card,hash,type,player,owner,now()).first<{id:string;card_number:string}>();
  if(!r)fail(400,"Turn on your Club Rewards program first");
  return {loyalty_enrolled:true,already_enrolled:r.id!==memberId,member_id:r.id,card_number:r.card_number};
}
async function unenroll(env:FirebaseEnv,owner:string,d:Data){
  const member=id(d.p_member_id), b=await env.DB.batch([
    env.DB.prepare("DELETE FROM cf_loyalty_transactions WHERE owner_id=?1 AND member_id=?2 AND EXISTS(SELECT 1 FROM cf_loyalty_members WHERE id=?2 AND owner_id=?1)").bind(owner,member),
    env.DB.prepare("DELETE FROM cf_loyalty_rewards WHERE owner_id=?1 AND member_id=?2 AND EXISTS(SELECT 1 FROM cf_loyalty_members WHERE id=?2 AND owner_id=?1)").bind(owner,member),
    env.DB.prepare("DELETE FROM cf_loyalty_members WHERE owner_id=? AND id=? RETURNING id").bind(owner,member),
  ]);
  if(!b[2].results?.length)fail(404,"Rewards member not found or access denied");return true;
}
interface Player { id:string; display_name:string }
async function profiles(env:FirebaseEnv,owner:string):Promise<Player[]>{
  return (await env.DB.prepare("SELECT id,display_name FROM cf_player_profiles WHERE owner_id=?").bind(owner).all<Player>()).results;
}
function resolver(rows:Player[]){
  const ids=new Set(rows.map(r=>r.id));
  const names=new Map<string,string|null>();
  for(const r of rows){const name=r.display_name.toLowerCase();names.set(name,names.has(name)?null:r.id);}
  return (candidate:unknown):string|null=>{const c=obj(candidate),provided=str(c.profile_id).toLowerCase();if(uuidPattern.test(provided)&&ids.has(provided))return provided;return names.get(str(c.name).trim().toLowerCase())??null;};
}
async function stamp(env:FirebaseEnv,owner:string,d:Data){
  const key=session(d);
  if(!Array.isArray(d.p_attendees)||d.p_attendees.length>1000)fail(400,"Invalid attendee list");
  const p=await program(env,owner);if(!p?.is_active)return {awarded:0,rewards:0,reason:"Loyalty program is not active"};
  const find=resolver(await profiles(env,owner));
  const candidates=Array.from(new Set(d.p_attendees.map(find).filter((v):v is string=>v!==null))).map(player=>({player,tx:crypto.randomUUID()}));
  if(!candidates.length)return {awarded:0,rewards:0};
  const packed=JSON.stringify(candidates), at=now();
  // Only the transactions inserted with these fresh request IDs can advance stamps.
  const matched=`SELECT t.member_id FROM cf_loyalty_transactions t JOIN json_each(?1) j ON t.id=json_extract(j.value,'$.tx') WHERE t.owner_id=?2`;
  const b=await env.DB.batch([
    env.DB.prepare(`INSERT INTO cf_loyalty_transactions(id,owner_id,member_id,transaction_type,stamp_delta,session_key,session_name,created_by,created_at)
      SELECT json_extract(j.value,'$.tx'),m.owner_id,m.id,'stamp_award',1,?3,?4,m.owner_id,?5 FROM json_each(?1) j
      JOIN cf_loyalty_members m ON m.player_profile_id=json_extract(j.value,'$.player') AND m.owner_id=?2 AND m.status='active'
      JOIN cf_loyalty_programs pr ON pr.id=m.program_id AND pr.owner_id=m.owner_id AND pr.is_active=1
      JOIN cf_player_profiles pp ON pp.id=m.player_profile_id AND pp.owner_id=m.owner_id
      WHERE 1 ON CONFLICT DO NOTHING RETURNING id`).bind(packed,owner,key,d.p_session_name==null?null:str(d.p_session_name),at),
    env.DB.prepare(`UPDATE cf_loyalty_members SET total_stamps=total_stamps+1,updated_at=?3 WHERE owner_id=?2 AND id IN (${matched})`).bind(packed,owner,at),
    env.DB.prepare(`WITH RECURSIVE eligible AS (
      SELECT m.id,m.owner_id,CAST((m.total_stamps-m.cycle_start)/pr.stamp_target AS INTEGER) AS due,
      (SELECT coalesce(max(r.milestone_no),0) FROM cf_loyalty_rewards r WHERE r.member_id=m.id) AS base
      FROM cf_loyalty_members m JOIN cf_loyalty_programs pr ON pr.id=m.program_id AND pr.owner_id=m.owner_id
      WHERE m.owner_id=?2 AND m.id IN (${matched}) AND m.total_stamps-m.cycle_start>=pr.stamp_target
    ), expanded(id,owner_id,due,base,n) AS (
      SELECT id,owner_id,due,base,1 FROM eligible UNION ALL SELECT id,owner_id,due,base,n+1 FROM expanded WHERE n<due
    ) INSERT INTO cf_loyalty_rewards(id,owner_id,member_id,milestone_no,redemption_code,issued_at)
      SELECT ${sqlUUID},owner_id,id,base+n,upper(hex(randomblob(6))),?3 FROM expanded RETURNING id`).bind(packed,owner,at),
    env.DB.prepare(`UPDATE cf_loyalty_members AS m SET cycle_start=cycle_start+max(0,CAST((total_stamps-cycle_start)/(SELECT stamp_target FROM cf_loyalty_programs WHERE id=m.program_id) AS INTEGER))*(SELECT stamp_target FROM cf_loyalty_programs WHERE id=m.program_id)
      WHERE owner_id=?2 AND id IN (${matched})`).bind(packed,owner),
  ]);
  return {awarded:b[0].results.length,rewards:b[2].results.length};
}
async function manualVoucher(env:FirebaseEnv,owner:string,d:Data){
  const player=id(d.p_profile_id),label=cut(str(d.p_label).trim(),40),award=str(d.p_award_type).trim()||"manual";
  if(!label)fail(400,"Enter the voucher reward name");if(![...awards,"manual"].includes(award))fail(400,"Unknown award");
  const days=d.p_expiry_days==null?expiryDays(await voucherSettings(env,owner)):Math.max(0,Math.min(Number(d.p_expiry_days),365));
  if(!Number.isInteger(days))fail(400,"Invalid expiry days");
  const vid=crypto.randomUUID(),code=voucherCode();
  const r=await env.DB.prepare(`INSERT INTO cf_loyalty_vouchers(id,owner_id,player_profile_id,award_type,label,redemption_code,status,expires_at)
    SELECT ?1,owner_id,id,?2,?3,?4,'available',?5 FROM cf_player_profiles WHERE id=?6 AND owner_id=?7 RETURNING id`)
    .bind(vid,award,label,code,expires(days),player,owner).first();
  if(!r)fail(404,"Player not found");return {id:vid,code};
}
async function issueSession(env:FirebaseEnv,owner:string,d:Data){
  const key=session(d);if(!isObject(d.p_candidates))fail(400,"Invalid winners list");
  const vo=await voucherSettings(env,owner),empty={issued:0,pending:0,skipped:0};
  if(str(vo.enabled)!=="true")return {...empty,reason:"Winner vouchers are off"};
  if((int(d.p_players,5)??0)<(int(vo.minPlayers,3)??0))return {...empty,reason:"Not enough players in this session"};
  const min=int(vo.minMatches,3)??0, one=str(vo.onePerPlayer)!=="false", first=str(vo.ties)==="first", pending=str(vo.approval)==="manual";
  const status=pending?"pending":"available",exp=pending?null:expires(expiryDays(vo)),find=resolver(await profiles(env,owner));
  const previous=(await env.DB.prepare("SELECT player_profile_id FROM cf_loyalty_vouchers WHERE owner_id=? AND session_key=?").bind(owner,key).all<{player_profile_id:string}>()).results;
  const seen=new Set(previous.map(v=>v.player_profile_id));
  const plans:D1PreparedStatement[]=[];let scheduled=0,skipped=0;
  for(const award of awards){
    const setting=obj(obj(vo.awards)[award]);if(str(setting.on)!=="true")continue;
    const list=d.p_candidates[award];if(!Array.isArray(list))continue;if(list.length>1000)fail(400,"Too many candidates");
    const eligible=list.map(v=>({v,rank:int(obj(v).rank,4),games:int(obj(v).games,4)})).filter(c=>c.rank!==null&&c.games!==null&&c.games>=min);
    if(!eligible.length)continue;const best=Math.min(...eligible.map(c=>c.rank!));
    const rows:{player:string;id:string;code:string}[]=[],local=new Set<string>();
    for(const c of eligible.filter(v=>v.rank===best)){
      const player=find(c.v);
      if(!player||(one&&seen.has(player))){skipped++;continue;}
      if(local.has(player)){skipped++;if(first)break;continue;}
      rows.push({player,id:crypto.randomUUID(),code:voucherCode()});local.add(player);if(one)seen.add(player);if(first)break;
    }
    if(!rows.length)continue;scheduled+=rows.length;
    plans.push(env.DB.prepare(`INSERT INTO cf_loyalty_vouchers(id,owner_id,player_profile_id,award_type,label,session_key,session_name,redemption_code,status,expires_at)
      SELECT json_extract(j.value,'$.id'),p.owner_id,p.id,?3,?4,?5,?6,json_extract(j.value,'$.code'),?7,?8 FROM json_each(?1) j
      JOIN cf_player_profiles p ON p.id=json_extract(j.value,'$.player') AND p.owner_id=?2
      WHERE (?9=0 OR NOT EXISTS(SELECT 1 FROM cf_loyalty_vouchers v WHERE v.owner_id=p.owner_id AND v.player_profile_id=p.id AND v.session_key=?5))
      ON CONFLICT DO NOTHING RETURNING id`).bind(JSON.stringify(rows),owner,award,cut(str(setting.label).trim()||"Free Session",40),key,cut(str(d.p_session_name),100),status,exp,one?1:0));
  }
  const results=plans.length?await env.DB.batch(plans):[];
  const count=results.reduce((n,r)=>n+r.results.length,0);
  return {issued:pending?0:count,pending:pending?count:0,skipped:skipped+scheduled-count};
}
async function voucherStatus(env:FirebaseEnv,owner:string,d:Data){
  const vid=id(d.p_id),action=str(d.p_action);
  let q:D1PreparedStatement;
  if(action==="approve")q=env.DB.prepare("UPDATE cf_loyalty_vouchers SET status='available',expires_at=? WHERE id=? AND owner_id=? AND status='pending' AND deleted_at IS NULL RETURNING id").bind(expires(expiryDays(await voucherSettings(env,owner))),vid,owner);
  else if(action==="cancel")q=env.DB.prepare("UPDATE cf_loyalty_vouchers SET status='cancelled' WHERE id=? AND owner_id=? AND status IN ('pending','available') AND deleted_at IS NULL RETURNING id").bind(vid,owner);
  else if(action==="delete")q=env.DB.prepare("UPDATE cf_loyalty_vouchers SET deleted_at=? WHERE id=? AND owner_id=? AND deleted_at IS NULL RETURNING id").bind(now(),vid,owner);
  else fail(400,"Unknown voucher action");
  if(!await q.first())fail(404,"Voucher not found or already finished");return true;
}
async function redeem(env:FirebaseEnv,owner:string,d:Data){
  const code=str(d.p_code).trim().toUpperCase(),name=cut(str(d.p_session_name),100),at=now();
  if(!code||code.length>100)fail(400,"Invalid reward code");
  const b=await env.DB.batch([
    env.DB.prepare(`UPDATE cf_loyalty_rewards SET status='redeemed',redeemed_at=?1,redeemed_by=?2,redeemed_session_name=?3
      WHERE owner_id=?2 AND upper(redemption_code)=?4 AND status='available'
      RETURNING id AS reward_id,redeemed_at,(SELECT p.display_name FROM cf_loyalty_members m JOIN cf_player_profiles p ON p.id=m.player_profile_id AND p.owner_id=m.owner_id WHERE m.id=cf_loyalty_rewards.member_id AND m.owner_id=?2) AS player_name`).bind(at,owner,name,code),
    env.DB.prepare(`UPDATE cf_loyalty_vouchers SET status='redeemed',redeemed_at=?1,redeemed_by=?2,redeemed_session_name=?3
      WHERE owner_id=?2 AND upper(redemption_code)=?4 AND status='available' AND deleted_at IS NULL AND (expires_at IS NULL OR expires_at>?1)
      AND NOT EXISTS(SELECT 1 FROM cf_loyalty_rewards WHERE owner_id=?2 AND upper(redemption_code)=?4 AND redeemed_at=?1 AND status='redeemed')
      RETURNING id AS reward_id,redeemed_at,label,(SELECT p.display_name FROM cf_player_profiles p WHERE p.id=cf_loyalty_vouchers.player_profile_id AND p.owner_id=?2) AS player_name`).bind(at,owner,name,code),
  ]);
  if(b[0].results.length)return {success:true,kind:"stamp",...(b[0].results[0] as Data)};
  if(b[1].results.length)return {success:true,kind:"voucher",...(b[1].results[0] as Data)};
  fail(400,"Reward code is invalid, already redeemed, expired or belongs to another organizer");
}
export async function handleLoyalty(request:Request,env:FirebaseEnv,json:Reply):Promise<Response|null>{
  const name=new URL(request.url).pathname.match(/^\/rest\/v1\/rpc\/([a-z_0-9]+)$/)?.[1];
  if(!name||!endpoints.has(name))return null;if(request.method!=="POST")return json({message:"Method not allowed"},405);
  try {
    const owner=(await requireOrganizer(request,env)).id,d=await body(request);
    switch(name){
      case "cf_get_my_loyalty_program":{const p=await program(env,owner);return json(p?outputProgram(p):null);}
      case "cf_get_my_loyalty_members":return json(await members(env,owner));
      case "cf_get_my_vouchers":return json(await vouchers(env,owner));
      case "cf_save_loyalty_program":return json(await saveProgram(env,owner,d));
      case "cf_organizer_enroll_player_loyalty":return json(await enroll(env,owner,d));
      case "cf_organizer_unenroll_player_loyalty":return json(await unenroll(env,owner,d));
      case "cf_set_loyalty_membership_type":{
        const r=await env.DB.prepare("UPDATE cf_loyalty_members SET membership_type=?,updated_at=? WHERE id=? AND owner_id=? RETURNING id")
          .bind(membership(d.p_membership_type??null),now(),id(d.p_member_id),owner).first();
        if(!r)fail(404,"Rewards member not found");return json(true);
      }
      case "cf_award_session_loyalty_stamps":return json(await stamp(env,owner,d));
      case "cf_issue_session_vouchers":return json(await issueSession(env,owner,d));
      case "cf_organizer_issue_voucher":return json(await manualVoucher(env,owner,d));
      case "cf_set_voucher_status":return json(await voucherStatus(env,owner,d));
      case "cf_redeem_loyalty_reward":return json(await redeem(env,owner,d));
      default:return null;
    }
  }catch(e){if(e instanceof AuthError)return json({message:e.message},e.status);return json({message:"Rewards database request failed"},503);}
}
