import fs from "node:fs";
import {createHash} from "node:crypto";
const base=process.argv[2]??"http://127.0.0.1:8788";
if(!/^http:\/\/127\.0\.0\.1:(?:8787|8788|8789)$/.test(base))throw Error("Local validation endpoint only");
const manifest=JSON.parse(fs.readFileSync("courtflow-backup/d1_images_manifest.json","utf8"));
let verified=0,bytes=0;
for(const f of manifest){
  const url=base+"/storage/v1/object/public/cf-loyalty-assets/"+f.key.split("/").map(encodeURIComponent).join("/");
  const res=await fetch(url);if(!res.ok)throw Error("Asset download failed: HTTP "+res.status+" (record "+(verified+1)+")");
  const data=Buffer.from(await res.arrayBuffer());
  if(data.length!==f.size||res.headers.get("content-type")!==f.mime||createHash("sha256").update(data).digest("hex")!==f.sha256)throw Error("Asset verification failed (record "+(verified+1)+")");
  const head=await fetch(url,{method:"HEAD"});
  if(!head.ok||Number(head.headers.get("content-length"))!==f.size)throw Error("Asset HEAD verification failed");
  const conditional=await fetch(url,{headers:{"If-None-Match":'"'+f.sha256+'"'}});
  if(conditional.status!==304)throw Error("Conditional cache verification failed");
  verified++;bytes+=data.length;
}
console.log("Verified images:",verified);
console.log("Verified bytes:",bytes);
console.log("SHA-256 checksums, content types, HEAD and ETag: PASS");
