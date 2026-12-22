import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";

const root=path.resolve("courtflow-backup/images/cf-loyalty-assets");
const out=path.resolve("courtflow-backup/d1_images_import.sql");
const manifestPath=path.resolve("courtflow-backup/d1_images_manifest.json");
const CHUNK=262144,PIECE=24576,MAX=2097152;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const filename=/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.(?:png|jpe?g|webp)$/i;
const q=s=>"'"+s.replace(/'/g,"''")+"'";
const digest=b=>createHash("sha256").update(b).digest("hex");
const accounts=new Set();
let inside=false;
for(const line of fs.readFileSync("courtflow-backup/accounts.sql","utf8").split(/\r?\n/)){
  if(line.startsWith("COPY auth.users ")){inside=true;continue;}
  if(inside&&line==="\\.")break;
  if(inside){const id=line.split("\t")[1];if(!uuid.test(id))throw Error("Invalid backup account");accounts.add(id);}
}
if(accounts.size!==3)throw Error("Expected three original accounts");
const files=[];
for(const folder of fs.readdirSync(root,{withFileTypes:true})){
  if(!folder.isDirectory()||!accounts.has(folder.name))throw Error("Unexpected image owner folder");
  for(const item of fs.readdirSync(path.join(root,folder.name),{withFileTypes:true})){
    if(!item.isFile()||!filename.test(item.name)||item.name.includes(".."))throw Error("Unexpected asset filename or directory");
    const key=folder.name+"/"+item.name,full=path.join(root,folder.name,item.name);
    const b=fs.readFileSync(full);
    const mime=/\.png$/i.test(item.name)?"image/png":/\.webp$/i.test(item.name)?"image/webp":"image/jpeg";
    const actual=b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?"image/png":b.subarray(0,3).equals(Buffer.from([255,216,255]))?"image/jpeg":b.subarray(0,4).toString()==="RIFF"&&b.subarray(8,12).toString()==="WEBP"?"image/webp":null;
    if(!b.length||b.length>MAX||actual!==mime)throw Error("Asset size or image signature requires review");
    files.push({key,owner:folder.name,mime,size:b.length,sha256:digest(b),b});
  }
}
if(files.length!==24||files.reduce((n,f)=>n+f.size,0)!==19177033)throw Error("Backup count or byte total differs from verified audit");
const statements=[];let chunks=0;
for(const f of files){
  statements.push(`INSERT INTO cf_asset_objects(path,owner_id,mime_type,byte_size,sha256) VALUES(${q(f.key)},${q(f.owner)},${q(f.mime)},${f.size},${q(f.sha256)});`);
  for(let at=0;at<f.size;at+=CHUNK){
    const chunk=f.b.subarray(at,at+CHUNK),n=at/CHUNK;
    for(let i=0;i<chunk.length;i+=PIECE){
      const literal="X'"+chunk.subarray(i,i+PIECE).toString("hex")+"'";
      statements.push(i===0?`INSERT INTO cf_asset_chunks(path,chunk_no,data) VALUES(${q(f.key)},${n},${literal});`:`UPDATE cf_asset_chunks SET data=CAST(data||${literal} AS BLOB) WHERE path=${q(f.key)} AND chunk_no=${n};`);
    }
    chunks++;
  }
}
if(chunks!==85)throw Error("Unexpected chunk count");
if(statements.some(s=>Buffer.byteLength(s)>90000))throw Error("SQL statement too large");
fs.writeFileSync(out,statements.join("\n")+"\n","utf8");
fs.writeFileSync(manifestPath,JSON.stringify(files.map(({key,mime,size,sha256})=>({key,mime,size,sha256})),null,2)+"\n","utf8");
console.log("Image import prepared:",files.length,"files,",chunks,"binary chunks,",statements.length,"SQL statements");
console.log("Original bytes:",files.reduce((n,f)=>n+f.size,0));
