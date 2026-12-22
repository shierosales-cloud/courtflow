// Standalone local smoke test: real SQLite queries, synthetic accounts, mocked auth/network.
// Run: node --test courtflow-api-test/tests/state-photo-refs-smoke.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { stripTypeScriptTypes } from "node:module";
import { createHash } from "node:crypto";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const read = path => readFileSync(new URL(path, root), "utf8");
const photo = "data:image/jpeg;base64," + "A".repeat(32000);
const ref = createHash("sha256").update(photo).digest("hex");
const at = "2026-01-01T01:00:00.000000Z";
const next = "2026-01-01T01:01:00.000000Z";
const photoPath = "/rest/v1/cf_state_photos";
const getState = (id, compact = false) => "/rest/v1/cf_state?select=data,updated_at&user_id=eq." + id + (compact ? "&photo_refs=1" : "");

async function server() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  for (const m of ["0001_initial_courtflow_schema.sql","0002_firebase_session_controls.sql","0003_d1_image_storage.sql","0004_firebase_uid_mapping.sql","0005_state_photo_refs.sql"])
    db.exec(read("migrations/" + m));
  const insert = db.prepare("INSERT INTO cf_accounts(id,email,email_key) VALUES(?,?,?)");
  insert.run("owner-a","a@example.invalid","a@example.invalid");
  insert.run("owner-b","b@example.invalid","b@example.invalid");
  // D1-compatible adapter over actual SQLite. Production auth remains untouched.
  const DB = {prepare(sql) { return {bind(...args) {
    const st=db.prepare(sql);
    return {first:async()=>st.get(...args)??null,all:async()=>({results:st.all(...args)}),run:async()=>st.run(...args)};
  }} }};
  let source = stripTypeScriptTypes(read("src/rest/index.ts"), {mode:"strip"});
  source = source.replace(/import\s*\{[\s\S]*?\}\s*from "\.\.\/auth\/firebase";/, `
    class AuthError extends Error { constructor(status,message){super(message);this.status=status} }
    async function requireOrganizer(request){const id=request.headers.get("Authorization");if(!["owner-a","owner-b"].includes(id))throw new AuthError(401,"Unauthorized");return {id}}
  `);
  const {handleRest} = await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
  async function call(path,{method="GET",owner="owner-a",body,prefer}={}) {
    const headers = {"Content-Type":"application/json"};
    if(owner) headers.Authorization=owner;
    if(prefer) headers.Prefer=prefer;
    const r = await handleRest(new Request("https://example.invalid"+path,{method,headers,...(body===undefined?{}:{body:JSON.stringify(body)})}),{DB},(d,status=200)=>Response.json(d,{status}));
    return {status:r.status,data:await r.json()};
  }
  return {db,call};
}
test("photo archive is immutable, private, checked, and state remains compatible", async()=>{
  const {db,call}=await server();
  assert.equal((await call(photoPath,{method:"POST",owner:null,body:{ref,photo}})).status,401);
  assert.equal((await call(photoPath,{method:"POST",body:{ref:"0".repeat(64),photo}})).status,400);
  assert.equal((await call(photoPath,{method:"POST",body:{ref,photo}})).status,201);
  assert.equal((await call(photoPath,{method:"POST",body:{ref,photo}})).status,200);
  assert.equal(db.prepare("select count(*) n from cf_state_photos").get().n,1);
  assert.equal((await call(photoPath+"?ref="+ref,{owner:"owner-b"})).status,404);
  assert.deepEqual((await call(photoPath+"?ref="+ref)).data,{ref,photo});
  const compact={p:{Alice:{profileId:"p1",cfPhotoRef:ref,r:4.2}},sessions:[{start:1,end:2}],ts:1};
  const post="/rest/v1/cf_state?on_conflict=user_id&select=updated_at";
  const opts={method:"POST",prefer:"resolution=ignore-duplicates,return=representation"};
  assert.equal((await call(post,{...opts,owner:"owner-b",body:{user_id:"owner-b",data:compact,updated_at:at}})).status,409);
  assert.equal((await call(post,{...opts,body:{user_id:"owner-a",data:compact,updated_at:at}})).status,201);
  assert.ok(db.prepare("select length(data) n from cf_state").get().n<500);
  const full=structuredClone(compact);
  full.p.Alice.photo=photo;delete full.p.Alice.cfPhotoRef;
  assert.deepEqual((await call(getState("owner-a",true))).data[0].data,compact);
  assert.deepEqual((await call(getState("owner-a"))).data[0].data,full);
  assert.deepEqual((await call(getState("owner-a"),{owner:"owner-b"})).data,[]);
  const patch="/rest/v1/cf_state?user_id=eq.owner-a&updated_at=eq."+encodeURIComponent(at)+"&select=updated_at";
  assert.equal((await call(patch,{method:"PATCH",body:{data:full,updated_at:next}})).data.length,1);
  assert.deepEqual((await call(getState("owner-a"))).data[0].data,full);
  assert.deepEqual((await call(patch,{method:"PATCH",body:{data:compact,updated_at:next}})).data,[]);
  db.close();
});
test("frontend compacts only cloud copy, restores cached and remote photos, retains history",async()=>{
  const html=read("../public/index.html");
  const start=html.indexOf("var CFPHOTO_DIGESTS=");
  const end=html.indexOf("async function cfWrite",start);
  assert.ok(start>0&&end>start);
  const local={p:{Alice:{photo,profileId:"p1",r:4.2},Bob:{photo:"https://example.invalid/photo.png"}},sessions:[{name:"Previous"}]};
  const original=structuredClone(local);
  const archive=new Map();
  let gets=0,posts=0;
  const context={crypto,TextEncoder,S:local,Map,Set,Array,Object,JSON,Promise,Error,
    api:async(path,o)=>{
      if(o.m==="POST"){posts++;archive.set(o.b.ref,o.b.photo);return {ref:o.b.ref}}
      gets++;const id=path.split("=")[1];if(!archive.has(id))throw new Error("missing photo");return {ref:id,photo:archive.get(id)};
    }};
  vm.createContext(context); vm.runInContext(html.slice(start,end),context);
  const normalize = x=>JSON.parse(JSON.stringify(x));
  const wire=await context.cfPhotoPrepare(structuredClone(local),"token");
  assert.equal(posts,1);assert.equal(wire.p.Alice.cfPhotoRef,ref);assert.equal(wire.p.Alice.photo,undefined);
  assert.deepEqual(local,original);
  assert.deepEqual(normalize(await context.cfPhotoRestore(structuredClone(wire),"token")),original);
  assert.equal(gets,0);
  await context.cfPhotoPrepare(structuredClone(local),"token");assert.equal(posts,1);
  context.CFPHOTO_KNOWN.clear();context.S={p:{}};
  assert.deepEqual(normalize(await context.cfPhotoRestore(structuredClone(wire),"token")),original);assert.equal(gets,1);
  archive.clear();context.CFPHOTO_KNOWN.clear();
  await assert.rejects(context.cfPhotoRestore(structuredClone(wire),"token"));
  context.api=async()=>{const e=new Error("full");e.status=507;throw e};
  assert.deepEqual(normalize(await context.cfPhotoPrepare(structuredClone(local),"token")),original);
});
