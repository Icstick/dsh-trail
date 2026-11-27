import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
import { createHash, createHmac, randomUUID } from 'node:crypto';
const BASE='http://127.0.0.1:2830', url=new URL(BASE), AUTH=url.host, HOME=path.join(os.homedir(),'.dsh');
const b64=b=>Buffer.from(b).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const un=s=>Buffer.from(s.replace(/-/g,'+').replace(/_/g,'/'),'base64');
const secret=un(fs.readFileSync(path.join(HOME,'.credentials.yaml'),'utf8').match(/browser-session:[\s\S]*?secret:\s*([A-Za-z0-9_\-]+)/)[1]);
const now=Date.now(); const body=b64(JSON.stringify({version:1,authority:AUTH,issuedAt:now,expiresAt:now+86400000}));
const cookie='dsh-auth-'+b64(createHash('sha256').update(AUTH).digest())+'=v1.'+body+'.'+b64(createHmac('sha256',secret).update(body).digest());
const rpc=(method,args)=>new Promise(res=>{
  const p=JSON.stringify({type:'client-request',rpcId:randomUUID(),method,payload:{args}});
  const q=http.request({host:url.hostname,port:+url.port,path:'/api/'+method,method:'POST',headers:{'content-type':'application/json','content-length':Buffer.byteLength(p),host:AUTH,cookie,origin:BASE}},r=>{
    let d='';r.on('data',c=>d+=c);r.on('end',()=>res({status:r.statusCode,body:d.slice(0,200)}));
  });
  q.on('error',e=>res({status:0,body:String(e.message)}));q.end(p);
});
const id='session-623904a1-d222-49d6-9b7c-30a715cac5d2';
for (const method of ['session/delete','session/archive','session/remove','session/close']) {
  const r = await rpc(method, { request: { sessionId: id } });
  console.log(method, '->', r.status, r.body.replace(/\s+/g,' ').slice(0,140));
}
