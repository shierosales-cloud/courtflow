import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const root=fs.realpathSync(path.resolve("public"));
const mime={
 ".html":"text/html; charset=utf-8",".js":"text/javascript; charset=utf-8",
 ".mjs":"text/javascript; charset=utf-8",".css":"text/css; charset=utf-8",
 ".json":"application/json; charset=utf-8",".webmanifest":"application/manifest+json",
 ".png":"image/png",".jpg":"image/jpeg",".jpeg":"image/jpeg",".webp":"image/webp",
 ".svg":"image/svg+xml",".ico":"image/x-icon",".wasm":"application/wasm",
 ".woff":"font/woff",".woff2":"font/woff2",".mp3":"audio/mpeg",".wav":"audio/wav",
};
const inside=p=>p===root||p.startsWith(root+path.sep);
http.createServer((req,res)=>{
  const fail=(status,message)=>{res.writeHead(status,{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store"});res.end(message);};
  try{
    if(!["GET","HEAD"].includes(req.method))return fail(405,"Method not allowed");
    const u=new URL(req.url,"http://127.0.0.1:8080");
    const rel=decodeURIComponent(u.pathname);
    if(rel.includes("\\")||rel.split("/").some(p=>p.startsWith(".")))return fail(404,"Not found");
    let f=path.resolve(root,"."+rel);
    if(!inside(f)||!fs.existsSync(f))return fail(404,"Not found");
    if(fs.statSync(f).isDirectory())f=path.join(f,"index.html");
    if(!fs.existsSync(f))return fail(404,"Not found");
    f=fs.realpathSync(f);if(!inside(f))return fail(404,"Not found");
    const stat=fs.statSync(f);if(!stat.isFile())return fail(404,"Not found");
    const h={"Content-Type":mime[path.extname(f).toLowerCase()]??"application/octet-stream","Cache-Control":"no-cache","Accept-Ranges":"bytes","X-Content-Type-Options":"nosniff"};
    let start=0,end=stat.size-1,status=200;
    if(req.headers.range){
      const m=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      if(!m||(!m[1]&&!m[2])||!stat.size){res.writeHead(416,{"Content-Range":"bytes */"+stat.size});return res.end();}
      if(!m[1])start=Math.max(0,stat.size-Number(m[2]));
      else {start=Number(m[1]);if(m[2])end=Math.min(end,Number(m[2]));}
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>end||start>=stat.size){res.writeHead(416,{"Content-Range":"bytes */"+stat.size});return res.end();}
      status=206;h["Content-Range"]="bytes "+start+"-"+end+"/"+stat.size;
    }
    h["Content-Length"]=String(Math.max(0,end-start+1));res.writeHead(status,h);
    if(req.method==="HEAD"||!stat.size)return res.end();
    const stream=fs.createReadStream(f,{start,end});stream.on("error",()=>res.destroy());stream.pipe(res);
  }catch{if(!res.headersSent)fail(400,"Invalid request");else res.destroy();}
}).listen(8080,"127.0.0.1",()=>console.log("CourtFlow local preview ready at http://127.0.0.1:8080"));
