import { AuthError, requireOrganizer, type FirebaseEnv } from "../auth/firebase";

const BASE="/storage/v1/object/";
const BUCKET="cf-loyalty-assets";
const MAX=2*1024*1024;
const CHUNK=256*1024;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NAME=/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.(?:png|jpe?g|webp)$/i;
const CORS={
  "Access-Control-Allow-Origin":"*",
  "Access-Control-Allow-Methods":"GET, HEAD, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":"Authorization, Content-Type, apikey, x-upsert, Cache-Control, If-None-Match",
  "Access-Control-Expose-Headers":"ETag, Content-Length, Content-Type",
  "X-Content-Type-Options":"nosniff",
};
function error(message:string,status:number):Response {
  return new Response(JSON.stringify({message,error:message}),{status,headers:{...CORS,"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
}
function success(value:unknown):Response {
  return new Response(JSON.stringify(value),{status:200,headers:{...CORS,"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
}
function imageType(b:Uint8Array):string|null {
  if(b.length>=8&&[137,80,78,71,13,10,26,10].every((v,i)=>b[i]===v))return "image/png";
  if(b.length>=3&&b[0]===255&&b[1]===216&&b[2]===255)return "image/jpeg";
  if(b.length>=12&&[82,73,70,70].every((v,i)=>b[i]===v)&&[87,69,66,80].every((v,i)=>b[i+8]===v))return "image/webp";
  return null;
}
function expected(name:string):string {
  return /\.png$/i.test(name)?"image/png":/\.webp$/i.test(name)?"image/webp":"image/jpeg";
}
async function readImage(req:Request):Promise<Uint8Array<ArrayBuffer>>{
  const len=Number(req.headers.get("Content-Length")??0);
  if(len>MAX)throw new AuthError(413,"The image must be 2 MB or smaller.");
  const reader=req.body?.getReader();if(!reader)throw new AuthError(400,"An image is required.");
  const parts:Uint8Array[]=[];let size=0;
  try{for(;;){const r=await reader.read();if(r.done)break;size+=r.value.byteLength;if(size>MAX){await reader.cancel();throw new AuthError(413,"The image must be 2 MB or smaller.");}parts.push(r.value);}}
  catch(e){if(e instanceof AuthError)throw e;throw new AuthError(400,"Unable to read image.");}
  if(!size)throw new AuthError(400,"An image is required.");
  const bytes=new Uint8Array(size);let pos=0;for(const part of parts){bytes.set(part,pos);pos+=part.length;}return bytes;
}
interface Meta{mime_type:string;byte_size:number;sha256:string}
type Binary=number[]|ArrayBuffer|Uint8Array;
function binary(value:Binary):Uint8Array {return value instanceof Uint8Array?value:new Uint8Array(value as ArrayBuffer);}
function cacheStorage():Cache|null {try{return caches.default;}catch{return null;}}
function cacheKey(url:URL,owner:string,name:string):Request {
  return new Request(url.origin+BASE+"public/"+BUCKET+"/"+encodeURIComponent(owner)+"/"+encodeURIComponent(name));
}
function matchesTag(req:Request,etag:string):boolean {
  const tag=req.headers.get("If-None-Match");return !!tag&&tag.split(",").some(v=>v.trim()==="*"||v.trim().replace(/^W\//,"")===etag);
}
function headers(meta:Meta):Headers {
  return new Headers({...CORS,"Content-Type":meta.mime_type,"Content-Length":String(meta.byte_size),"Cache-Control":"public, max-age=300","ETag":'"'+meta.sha256+'"',"Content-Disposition":"inline"});
}
async function getImage(req:Request,env:FirebaseEnv,path:string,key:Request):Promise<Response>{
  const cache=cacheStorage();
  if(req.method==="GET"&&cache){try{
    const hit=await cache.match(key);
    if(hit){
      if(matchesTag(req,hit.headers.get("ETag")??"")){const h=new Headers(hit.headers);h.delete("Content-Length");return new Response(null,{status:304,headers:h});}
      return hit;
    }
  }catch{/* Cache unavailable: read the database. */}}
  const meta=await env.DB.prepare("SELECT mime_type,byte_size,sha256 FROM cf_asset_objects WHERE path=?").bind(path).first<Meta>();
  if(!meta)return error("Image not found.",404);
  const h=headers(meta);
  if(matchesTag(req,h.get("ETag")!)){h.delete("Content-Length");return new Response(null,{status:304,headers:h});}
  if(req.method==="HEAD")return new Response(null,{headers:h});
  const result=await env.DB.prepare("SELECT chunk_no,data FROM cf_asset_chunks WHERE path=? ORDER BY chunk_no").bind(path).all<{chunk_no:number;data:Binary}>();
  const image=new Uint8Array(meta.byte_size);let offset=0;
  for(let i=0;i<result.results.length;i++){
    const r=result.results[i],chunk=binary(r.data);
    if(r.chunk_no!==i||chunk.length!==Math.min(CHUNK,meta.byte_size-offset)||offset+chunk.length>image.length)return error("Image data unavailable.",503);
    image.set(chunk,offset);offset+=chunk.length;
  }
  if(offset!==image.length)return error("Image data unavailable.",503);
  const res=new Response(image,{headers:h});
  if(cache){try{await cache.put(key,res.clone());}catch{/* The response remains usable. */}}
  return res;
}
export async function handleStorage(req:Request,env:FirebaseEnv):Promise<Response|null>{
  const url=new URL(req.url);if(!url.pathname.startsWith(BASE))return null;
  const segments=url.pathname.slice(BASE.length).split("/");
  const isPublic=segments[0]==="public";if(isPublic)segments.shift();
  if(segments[0]!==BUCKET)return null;
  if(req.method==="OPTIONS")return new Response(null,{status:204,headers:{...CORS,"Access-Control-Max-Age":"86400"}});
  try{
    if(segments.length!==3)return error("Invalid image path.",400);
    const owner=decodeURIComponent(segments[1]),name=decodeURIComponent(segments[2]);
    if(!UUID.test(owner)||!NAME.test(name)||name.includes(".."))return error("Invalid image path.",400);
    const path=owner+"/"+name,key=cacheKey(url,owner,name);
    if(isPublic){
      if(req.method!=="GET"&&req.method!=="HEAD")return error("Method not allowed.",405);
      return await getImage(req,env,path,key);
    }
    if(req.method!=="POST"&&req.method!=="DELETE")return error("Method not allowed.",405);
    const account=await requireOrganizer(req,env);if(account.id!==owner)return error("Access denied.",403);
    if(req.method==="DELETE"){
      const r=await env.DB.prepare("DELETE FROM cf_asset_objects WHERE path=? AND owner_id=? RETURNING path").bind(path,owner).first();
      if(!r)return error("Image not found.",404);
      try{await cacheStorage()?.delete(key);}catch{/* Expiry bounds stale public cache. */}
      return success({Key:BUCKET+"/"+path});
    }
    if(req.headers.get("x-upsert")?.toLowerCase()==="true")return error("Image replacement is not supported. Upload a new filename.",409);
    const mime=req.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
    if(mime!==expected(name))return error("Please upload a PNG, JPG or WebP image.",415);
    const bytes=await readImage(req);if(imageType(bytes)!==mime)return error("The image format does not match its filename.",415);
    const digest=await crypto.subtle.digest("SHA-256",bytes);
    const sha=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
    const statements=[env.DB.prepare("INSERT INTO cf_asset_objects(path,owner_id,mime_type,byte_size,sha256) VALUES (?,?,?,?,?)").bind(path,owner,mime,bytes.length,sha)];
    for(let i=0;i<bytes.length;i+=CHUNK){
      statements.push(env.DB.prepare("INSERT INTO cf_asset_chunks(path,chunk_no,data) VALUES (?,?,?)").bind(path,i/CHUNK,bytes.slice(i,i+CHUNK).buffer));
    }
    await env.DB.batch(statements);
    try{await cacheStorage()?.delete(key);}catch{/* Cache optional. */}
    return success({Key:BUCKET+"/"+path});
  }catch(e){
    if(e instanceof AuthError)return error(e.message,e.status);
    if(e instanceof URIError)return error("Invalid image path.",400);
    const message=e instanceof Error?e.message:"";
    if(/CF_ASSET_(?:OWNER|TOTAL)_QUOTA/.test(message))return error("Image storage limit reached. Remove unused images before uploading.",413);
    if(/UNIQUE constraint failed: cf_asset_objects.path/i.test(message))return error("Image already exists. Upload a new filename.",409);
    return error("Image storage unavailable.",503);
  }
}
