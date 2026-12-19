import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {SessionResponse,WorkspaceResponse,RunListResponse,RunDetailResponse,ConnectionResponse} from '../packages/contracts/src/index.ts';
if(process.env.APP_MODE!=='local-simulated')throw new Error('Smoke is local-only');
const origin=process.env.APP_ORIGIN??'http://localhost:3000';
if(!['localhost','127.0.0.1'].includes(new URL(origin).hostname))throw new Error('Local origin required');
const password=process.env.DEMO_OPERATOR_PASSWORD;if(!password)throw new Error('Missing fixture password');
assert.equal((await fetch(origin+'/health/ready')).status,200);
const login=await fetch(origin+'/api/v1/session',{method:'POST',headers:{'content-type':'application/json',origin},body:JSON.stringify({login:'operator',password})});
assert.equal(login.status,200);SessionResponse.parse(await login.json());
const cookie=login.headers.get('set-cookie')?.split(';')[0];assert.ok(cookie);
const read=async(path:string)=>fetch(origin+'/api/v1'+path,{headers:{cookie}});
const scope='/installations/101/repositories/501';
let ready=false;
for(let i=0;i<180;i++){const r=await read('/workspaces');const w=WorkspaceResponse.parse(await r.json());if(w.items[0]?.repositories.some(x=>x.repoId==='501'&&x.scopeState==='fresh')){ready=true;break;}await sleep(1000);}
assert.ok(ready,'worker did not validate repository');
const conn=ConnectionResponse.parse(await (await read(scope+'/connection')).json());assert.equal(conn.mode,'local-simulated');
let runId:string|undefined;
for(let i=0;i<180;i++){const r=RunListResponse.parse(await (await read(scope+'/runs?status=all&limit=1')).json());runId=r.items[0]?.runId;if(runId)break;await sleep(1000);}
assert.ok(runId);const detail=RunDetailResponse.parse(await (await read(scope+'/runs/'+runId)).json());assert.equal(detail.run.runId,runId);
assert.equal((await read('/installations/102/repositories/502/runs')).status,404);
console.log(JSON.stringify({smoke:'passed',mode:conn.mode,runId,providerWrites:0}));
