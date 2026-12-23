import { AuthError, requireOrganizer, type FirebaseEnv } from "../auth/firebase";

type Data = Record<string, unknown>;
type JsonResponse = (data: unknown, status?: number) => Response;

const PUBLIC = new Set([
  "cf_get_player_profile", "cf_get_player_portal", "cf_get_public_loyalty_card",
  "cf_get_public_loyalty_program", "cf_save_player_profile", "cf_save_player_profile_v2",
  "cf_player_remember_token",
]);
const ORGANIZER = new Set([
  "cf_create_incomplete_player", "cf_create_profile_invite", "cf_organizer_player_link",
  "cf_organizer_player_links", "cf_organizer_save_player", "cf_organizer_save_player_v2",
  "cf_organizer_delete_player",
]);

interface Profile {
  id: string; owner_id: string; display_name: string; full_name: string;
  level: number; gender: string; whatsapp: string; photo: string | null;
  birthday: string | null; edit_token: string | null; edit_hash: string;
}
interface Program { id: string; config: string; stamp_target: number }
interface Member {
  id: string; owner_id: string; player_profile_id: string; display_name: string;
  card_number: string; membership_type: string | null; total_stamps: number;
  cycle_start: number; stamp_target: number; config: string; status: string;
}
interface ProfileInput {
  display: string; key: string; full: string; level: number; gender: string;
  whatsapp: string; photo: string | null; birthday: string | null;
}
const now = () => new Date().toISOString().replace(/Z$/, "000Z");
const trim = (s: string) => s.replace(/^ +| +$/g, "");
const nameKey = (s: string) => trim(s).replace(/\s+/gu, " ").toLowerCase();

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), b => b.toString(16).padStart(2, "0")).join("");
}
async function hash(token: string): Promise<string> {
  const value = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(value), b => b.toString(16).padStart(2, "0")).join("");
}
function validToken(value: unknown): value is string {
  return typeof value === "string" && value.length >= 40 && value.length <= 100;
}
function idValue(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw new AuthError(400, "Invalid player identifier");
  }
  return value.toLowerCase();
}
function str(value: unknown, label: string, fallback = ""): string {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== "string") throw new AuthError(400, `Invalid ${label}`);
  return value;
}
function birthday(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new AuthError(400, "Enter a valid birthday");
  const date = new Date(value + "T00:00:00Z");
  const today = new Date();
  const min = new Date(today);
  min.setUTCFullYear(today.getUTCFullYear() - 120);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ||
      value > today.toISOString().slice(0, 10) || value < min.toISOString().slice(0, 10)) {
    throw new AuthError(400, "Enter a valid birthday");
  }
  return value;
}
function profileInput(d: Data, organizer: boolean, v2: boolean, incomplete = false): ProfileInput {
  const display = trim(str(d.p_display_name, "display name"));
  if (Array.from(display).length < 1 || Array.from(display).length > 40 || !nameKey(display).trim()) {
    throw new AuthError(400, "Display name must be 1–40 characters");
  }
  const fullRaw = str(d.p_full_name, "full name");
  const full = trim(fullRaw);
  if (Array.from(organizer ? fullRaw : full).length > 80 || (!organizer && !full && !incomplete)) {
    throw new AuthError(400, organizer ? "Full name is too long" : "Full name must be 1–80 characters");
  }
  const level = typeof d.p_level === "number" ? d.p_level : NaN;
  if (!Number.isInteger(level) || level < 1 || level > 7) throw new AuthError(400, "Choose a valid playing level");
  const gender = str(d.p_gender, "gender");
  if (!(organizer ? ["M", "W"] : ["", "M", "W"]).includes(gender)) throw new AuthError(400, "Choose a valid gender");
  const whatsappRaw = str(d.p_whatsapp, "WhatsApp number");
  if (Array.from(whatsappRaw).length > 30) throw new AuthError(400, "WhatsApp number is too long");
  const photo = d.p_photo === null || d.p_photo === undefined ? null : str(d.p_photo, "photo");
  if (photo !== null && photo.length > 700000) throw new AuthError(400, "Photo is too large. Please choose a smaller image");
  return { display, key: nameKey(display), full, level, gender, whatsapp: trim(whatsappRaw), photo, birthday: v2 ? birthday(d.p_birthday) : null };
}
async function readBody(request: Request): Promise<Data> {
  const max = 1950000;
  if (Number(request.headers.get("Content-Length") ?? 0) > max) throw new AuthError(413, "Request too large");
  const reader = request.body?.getReader();
  if (!reader) return {};
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const chunks: string[] = [];
  let size = 0;
  try {
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      size += r.value.byteLength;
      if (size > max) { await reader.cancel(); throw new AuthError(413, "Request too large"); }
      chunks.push(decoder.decode(r.value, { stream: true }));
    }
    chunks.push(decoder.decode());
    const raw = chunks.join("");
    const d = raw.trim() ? JSON.parse(raw) : {};
    if (!d || typeof d !== "object" || Array.isArray(d)) throw new AuthError(400, "Invalid request");
    return d as Data;
  } catch (e) {
    if (e instanceof AuthError) throw e;
    throw new AuthError(400, "Invalid request");
  }
}

async function findProfile(env: FirebaseEnv, token: unknown): Promise<Profile | null> {
  if (!validToken(token)) return null;
  return env.DB.prepare(`SELECT id,owner_id,display_name,full_name,level,gender,whatsapp,photo,birthday,edit_token,edit_hash
    FROM cf_player_profiles WHERE edit_hash=?`).bind(await hash(token)).first<Profile>();
}
async function inviteOwner(env: FirebaseEnv, token: unknown): Promise<string | null> {
  if (!validToken(token)) return null;
  return (await env.DB.prepare("SELECT owner_id FROM cf_profile_invites WHERE token_hash=? AND revoked_at IS NULL")
    .bind(await hash(token)).first<{owner_id: string}>())?.owner_id ?? null;
}
async function profileRead(env: FirebaseEnv, token: unknown): Promise<Data | null> {
  const p = await findProfile(env, token);
  if (!p) return null;
  const m = await env.DB.prepare("SELECT 1 AS enrolled FROM cf_loyalty_members WHERE player_profile_id=? AND owner_id=? AND status='active' LIMIT 1")
    .bind(p.id, p.owner_id).first();
  return { display_name:p.display_name, full_name:p.full_name, level:p.level, gender:p.gender,
    whatsapp:p.whatsapp, photo:p.photo, birthday:p.birthday, loyalty_enrolled:!!m };
}
const MEMBER_SELECT = `SELECT m.id,m.owner_id,m.player_profile_id,p.display_name,m.card_number,m.membership_type,m.total_stamps,m.cycle_start,
  pr.stamp_target,pr.config,m.status FROM cf_loyalty_members m
  JOIN cf_player_profiles p ON p.id=m.player_profile_id AND p.owner_id=m.owner_id
  JOIN cf_loyalty_programs pr ON pr.id=m.program_id AND pr.owner_id=m.owner_id`;
async function memberResult(env: FirebaseEnv, m: Member, removeDesign: boolean): Promise<Data> {
  const result = await env.DB.prepare("SELECT redemption_code FROM cf_loyalty_rewards WHERE member_id=? AND owner_id=? AND status='available' ORDER BY issued_at")
    .bind(m.id,m.owner_id).all<{redemption_code:string}>();
  const config = JSON.parse(m.config) as Data;
  if (removeDesign) delete config.voucherDesign;
  return {program_name: config.programName ?? null, config, card_number:m.card_number,
    membership_type:m.membership_type, total_stamps:m.total_stamps,
    progress:Math.min(Math.max(m.total_stamps-m.cycle_start,0),m.stamp_target), stamp_target:m.stamp_target,
    available_rewards:result.results.length, available_reward_codes:result.results.map(r=>r.redemption_code), status:m.status};
}
async function vouchers(env: FirebaseEnv, profileId: string, owner: string): Promise<unknown[]> {
  return (await env.DB.prepare(`SELECT label,redemption_code AS code,award_type,expires_at,session_name FROM cf_loyalty_vouchers
    WHERE player_profile_id=? AND owner_id=? AND status='available' AND deleted_at IS NULL AND (expires_at IS NULL OR expires_at>?) ORDER BY issued_at`)
    .bind(profileId,owner,now()).all()).results;
}
async function playerPortal(env: FirebaseEnv, token: unknown): Promise<Data | null> {
  const p = await findProfile(env, token);
  if (!p) return null;
  const member = await env.DB.prepare(MEMBER_SELECT + " WHERE m.player_profile_id=? AND m.owner_id=? AND m.status='active' AND pr.is_active=1 ORDER BY m.created_at DESC LIMIT 1")
    .bind(p.id,p.owner_id).first<Member>();
  const program = await env.DB.prepare("SELECT config FROM cf_loyalty_programs WHERE owner_id=?").bind(p.owner_id).first<{config:string}>();
  const design = program ? (JSON.parse(program.config) as Data).voucherDesign ?? null : null;
  return {player_name:p.display_name, photo:p.photo, level_name:
    ["Newbie","Novice","Low Intermediate","High Intermediate","Advanced","Expert","Professional"][p.level-1] ?? "CourtFlow Player",
    loyalty:member ? await memberResult(env,member,true) : null, vouchers:await vouchers(env,p.id,p.owner_id), voucher_design:design};
}
async function publicCard(env: FirebaseEnv, token: unknown): Promise<Data | null> {
  if (!validToken(token)) return null;
  const m = await env.DB.prepare(MEMBER_SELECT + " WHERE m.card_token_hash=? AND m.status='active'").bind(await hash(token)).first<Member>();
  if (!m) return null;
  return {player_name:m.display_name,...await memberResult(env,m,false),vouchers:await vouchers(env,m.player_profile_id,m.owner_id)};
}
async function publicProgram(env: FirebaseEnv, token: unknown): Promise<Data | null> {
  const owner = await inviteOwner(env,token);
  if (!owner) return null;
  const p = await env.DB.prepare("SELECT id,config,stamp_target FROM cf_loyalty_programs WHERE owner_id=? AND is_active=1").bind(owner).first<Program>();
  if (!p) return null;
  const config=JSON.parse(p.config) as Data;
  return {id:p.id,program_name:config.programName ?? null,config,stamp_target:p.stamp_target};
}
function insertPlayer(env: FirebaseEnv, id: string, owner: string, p: ProfileInput, editHash: string, token: string) {
  return env.DB.prepare(`INSERT INTO cf_player_profiles
    (id,owner_id,display_name,display_name_key,full_name,level,gender,whatsapp,photo,birthday,edit_hash,edit_token)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`)
    .bind(id,owner,p.display,p.key,p.full,p.level,p.gender,p.whatsapp,p.photo,p.birthday,editHash,token);
}
async function organizerSave(env: FirebaseEnv, owner: string, d: Data, v2: boolean, incomplete = false): Promise<Data> {
  const input = incomplete ? {...d,p_full_name:"",p_whatsapp:"",p_level:3,p_gender:"",p_photo:null} : d;
  const p = profileInput(input,!incomplete,v2,incomplete);
  // Incomplete profiles have the same name checks, with empty optional identity details.
  const newId = d.p_id === undefined || d.p_id === null || incomplete;
  let id: string;
  if (newId) {
    id=crypto.randomUUID();
    const token=randomHex(32);
    await insertPlayer(env,id,owner,p,await hash(token),token).first();
  } else {
    id=idValue(d.p_id);
    const row=await env.DB.prepare(`UPDATE cf_player_profiles SET display_name=?1,display_name_key=?2,full_name=?3,level=?4,gender=?5,
      whatsapp=?6,photo=?7,birthday=CASE WHEN ?8=1 THEN ?9 ELSE birthday END,updated_at=?10
      WHERE id=?11 AND owner_id=?12 RETURNING id`)
      .bind(p.display,p.key,p.full,p.level,p.gender,p.whatsapp,p.photo,v2?1:0,p.birthday,now(),id,owner).first();
    if (!row) throw new AuthError(404,"Player profile not found or access denied");
  }
  return {id,status:!incomplete && p.full && p.whatsapp && p.photo!==null ? "complete":"incomplete"};
}

async function publicSave(env: FirebaseEnv, d: Data, v2: boolean): Promise<Data> {
  const p=profileInput(d,false,v2);
  const hasEdit=validToken(d.p_edit);
  let edit: string, editHash: string, id: string, owner: string;
  let write: D1PreparedStatement;
  const invite=validToken(d.p_invite) ? await hash(d.p_invite) : null;
  if (hasEdit) {
    edit=d.p_edit as string;
    editHash=await hash(edit);
    const current=await env.DB.prepare("SELECT id,owner_id FROM cf_player_profiles WHERE edit_hash=?").bind(editHash).first<{id:string;owner_id:string}>();
    if(!current) throw new AuthError(404,"This edit link is invalid or expired");
    id=current.id; owner=current.owner_id;
    write=env.DB.prepare(`UPDATE cf_player_profiles SET display_name=?1,display_name_key=?2,full_name=?3,level=?4,gender=?5,whatsapp=?6,
      photo=COALESCE(?7,photo),birthday=CASE WHEN ?8=1 THEN ?9 ELSE birthday END,
      edit_token=CASE WHEN ?8=1 THEN COALESCE(edit_token,?10) ELSE edit_token END,updated_at=?11
      WHERE id=?12 AND owner_id=?13 AND edit_hash=?14 RETURNING id`)
      .bind(p.display,p.key,p.full,p.level,p.gender,p.whatsapp,p.photo,v2?1:0,p.birthday,edit,now(),id,owner,editHash);
  } else {
    if (!invite) throw new AuthError(400,"Ask the organizer for the registration link");
    const i=await env.DB.prepare("SELECT owner_id FROM cf_profile_invites WHERE token_hash=? AND revoked_at IS NULL").bind(invite).first<{owner_id:string}>();
    if (!i) throw new AuthError(404,"This registration link is invalid or has been revoked");
    owner=i.owner_id;
    if(v2 && p.whatsapp) {
      const digits=p.whatsapp.replace(/[^0-9]/g,"");
      if(digits) {
        const list=await env.DB.prepare("SELECT whatsapp FROM cf_player_profiles WHERE owner_id=? AND whatsapp<>''").bind(owner).all<{whatsapp:string}>();
        if(list.results.some(r=>r.whatsapp.replace(/[^0-9]/g,"")===digits)) {
          // A phone number is not proof of identity. Never rotate an existing private token based on that number.
          throw new AuthError(409,"A player profile already uses this WhatsApp number. Use your personal edit link or ask the organizer for help.");
        }
      }
    }
    id=crypto.randomUUID(); edit=randomHex(32); editHash=await hash(edit);
    write=env.DB.prepare(`INSERT INTO cf_player_profiles
      (id,owner_id,display_name,display_name_key,full_name,level,gender,whatsapp,photo,birthday,edit_hash,edit_token)
      SELECT ?1,owner_id,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11 FROM cf_profile_invites
      WHERE token_hash=?12 AND owner_id=?13 AND revoked_at IS NULL RETURNING id`)
      .bind(id,p.display,p.key,p.full,p.level,p.gender,p.whatsapp,p.photo,p.birthday,editHash,edit,invite,owner);
  }
  const statements=[write];
  let cardToken: string | null=null;
  if(v2 && d.p_join_loyalty===true && invite) {
    cardToken=randomHex(32);
    const cardNumber="CF-"+randomHex(5).toUpperCase();
    statements.push(env.DB.prepare(`INSERT INTO cf_loyalty_members
      (id,owner_id,program_id,player_profile_id,card_number,card_token_hash,status,consent_source)
      SELECT ?1,p.owner_id,pr.id,p.id,?2,?3,'active','registration'
      FROM cf_player_profiles p JOIN cf_loyalty_programs pr ON pr.owner_id=p.owner_id AND pr.is_active=1
      JOIN cf_profile_invites i ON i.owner_id=p.owner_id AND i.token_hash=?4 AND i.revoked_at IS NULL
      WHERE p.id=?5 AND p.owner_id=?6 AND p.edit_hash=?7
      ON CONFLICT(program_id,player_profile_id) DO UPDATE SET
      card_token_hash=excluded.card_token_hash,status='active',updated_at=?8
      WHERE cf_loyalty_members.owner_id=excluded.owner_id
      RETURNING id,card_number`)
      .bind(crypto.randomUUID(),cardNumber,await hash(cardToken),invite,id,owner,editHash,now()));
  }
  const results=await env.DB.batch(statements);
  if (!results[0].results?.length) throw new AuthError(404,"The registration or edit link is invalid or expired");
  const member=results[1]?.results?.[0] as {id:string;card_number:string}|undefined;
  if (!v2) return {id,edit_token:edit};
  return {id,edit_token:edit,birthday:p.birthday,loyalty_enrolled:!!member,
    card_token:member?cardToken:null,card_number:member?.card_number??null};
}

async function organizerLink(env: FirebaseEnv, owner: string, d: Data): Promise<Data> {
  const id=idValue(d.p_id);
  let r=await env.DB.prepare("SELECT edit_token FROM cf_player_profiles WHERE id=? AND owner_id=?").bind(id,owner).first<{edit_token:string|null}>();
  if(!r) throw new AuthError(404,"Player profile not found or access denied");
  if(r.edit_token!==null) return {edit_token:r.edit_token};
  if(d.p_confirm!==true) return {needs_confirm:true};
  const token=randomHex(32);
  r=await env.DB.prepare("UPDATE cf_player_profiles SET edit_token=?1,edit_hash=?2,updated_at=?3 WHERE id=?4 AND owner_id=?5 AND edit_token IS NULL RETURNING edit_token")
    .bind(token,await hash(token),now(),id,owner).first<{edit_token:string|null}>();
  if(!r) r=await env.DB.prepare("SELECT edit_token FROM cf_player_profiles WHERE id=? AND owner_id=?").bind(id,owner).first<{edit_token:string|null}>();
  if(!r?.edit_token) throw new AuthError(404,"Player profile not found or access denied");
  return {edit_token:r.edit_token};
}
async function organizerDelete(env: FirebaseEnv, owner: string, d: Data): Promise<boolean> {
  const id=idValue(d.p_id);
  const members="SELECT m.id FROM cf_loyalty_members m JOIN cf_player_profiles p ON p.id=m.player_profile_id AND p.owner_id=m.owner_id WHERE p.id=?2 AND p.owner_id=?1";
  const batch=await env.DB.batch([
    env.DB.prepare(`DELETE FROM cf_loyalty_transactions WHERE owner_id=?1 AND member_id IN (${members})`).bind(owner,id),
    env.DB.prepare(`DELETE FROM cf_loyalty_rewards WHERE owner_id=?1 AND member_id IN (${members})`).bind(owner,id),
    env.DB.prepare(`DELETE FROM cf_loyalty_members WHERE id IN (${members})`).bind(owner,id),
    env.DB.prepare("DELETE FROM cf_player_profiles WHERE owner_id=?1 AND id=?2 RETURNING id").bind(owner,id),
  ]);
  if(!batch[3].results?.length) throw new AuthError(404,"Player profile not found or access denied");
  return true;
}

export async function handlePlayers(request: Request,env: FirebaseEnv,json: JsonResponse): Promise<Response|null> {
  const name=new URL(request.url).pathname.match(/^\/rest\/v1\/rpc\/([a-z_0-9]+)$/)?.[1];
  if(!name||(!PUBLIC.has(name)&&!ORGANIZER.has(name))) return null;
  if(request.method!=="POST") return json({message:"Method not allowed"},405);
  try {
    const d=await readBody(request);
    switch(name) {
      case "cf_get_player_profile": return json(await profileRead(env,d.p_edit));
      case "cf_get_player_portal": return json(await playerPortal(env,d.p_access_token));
      case "cf_get_public_loyalty_card": return json(await publicCard(env,d.p_card_token));
      case "cf_get_public_loyalty_program": return json(await publicProgram(env,d.p_invite));
      case "cf_save_player_profile": return json(await publicSave(env,d,false));
      case "cf_save_player_profile_v2": return json(await publicSave(env,d,true));
      case "cf_player_remember_token": {
        if(!validToken(d.p_edit)) return json(false);
        const row=await env.DB.prepare("UPDATE cf_player_profiles SET edit_token=? WHERE edit_hash=? AND edit_token IS NULL RETURNING id").bind(d.p_edit,await hash(d.p_edit)).first();
        return json(!!row);
      }
    }
    const account=await requireOrganizer(request,env);
    const owner=account.id;
    switch(name) {
      case "cf_create_profile_invite": {
        const token=randomHex(32);
        await env.DB.prepare("INSERT INTO cf_profile_invites(id,owner_id,token_hash) VALUES (?,?,?)").bind(crypto.randomUUID(),owner,await hash(token)).run();
        return json({invite_token:token});
      }
      case "cf_create_incomplete_player": return json(await organizerSave(env,owner,d,false,true));
      case "cf_organizer_save_player": return json(await organizerSave(env,owner,d,false));
      case "cf_organizer_save_player_v2": return json(await organizerSave(env,owner,d,true));
      case "cf_organizer_player_link": return json(await organizerLink(env,owner,d));
      case "cf_organizer_player_links": {
        const result=await env.DB.prepare("SELECT id,edit_token FROM cf_player_profiles WHERE owner_id=? AND edit_token IS NOT NULL").bind(owner).all<{id:string;edit_token:string}>();
        return json(Object.fromEntries(result.results.map(r=>[r.id,r.edit_token])));
      }
      case "cf_organizer_delete_player": return json(await organizerDelete(env,owner,d));
      default: return null;
    }
  } catch(e) {
    if(e instanceof AuthError) return json({message:e.message},e.status);
    const message=e instanceof Error?e.message:"";
    if(/UNIQUE constraint failed: cf_player_profiles.owner_id, cf_player_profiles.display_name_key/i.test(message)) {
      return json({message:"The display name is already used by another player. Please add your last initial or a number so you are unique."},409);
    }
    return json({message:"Player database request failed"},503);
  }
}
