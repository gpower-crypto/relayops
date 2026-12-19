import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {spawn,type ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import type {AddressInfo} from 'node:net';
import {createPool,one,transaction} from '../../packages/db/src/db.ts';
import {loadConfig} from '../../packages/domain/src/runtime.ts';
import {createApp} from '../../apps/api/src/app.ts';
import {webhookHandler} from '../../apps/api/src/webhook.ts';
import {seedLocal} from '../../scripts/seed.ts';
import {createSimulator} from '../provider/simulator.ts';
import {fixtureLog} from '../../packages/contracts/src/fixtures.ts';
import {signWebhook,decodeCursor} from '../../packages/contracts/src/primitives.ts';
import {RunDetailResponse,RunListResponse,JobListResponse,SessionResponse,Recovery,LogManifest,LogLinesResponse,LogSearchResponse} from '../../packages/contracts/src/index.ts';
const fixtureWebhook=(run:{repository:unknown;status:string})=>Buffer.from(JSON.stringify({action:run.status==='completed'?'completed':'in_progress',installation:{id:101},repository:run.repository,workflow_run:run})+'\n');
const token=()=>randomBytes(32).toString('base64url');
async function until<T>(fn:()=>Promise<T|null|false|undefined>,label:string,ms=90000):Promise<T>{
  const deadline=Date.now()+ms;let last:unknown;
  while(Date.now()<deadline){try{const r=await fn();if(r!==null&&r!==false&&r!==undefined)return r;}catch(e){last=e;}await sleep(250);}
  throw new Error('Timed out: '+label+(last instanceof Error?' ('+last.message+')':''));
}
function isolatedDatabase(){
  const raw=process.env.TEST_DATABASE_URL;if(!raw||process.env.ALLOW_TEST_DB_RESET!=='1')throw new Error('Set TEST_DATABASE_URL and ALLOW_TEST_DB_RESET=1 for dedicated disposable test database');
  const u=new URL(raw);if(!['localhost','127.0.0.1','::1','[::1]'].includes(u.hostname)||u.pathname!=='/relayops_test')throw new Error('Only loopback relayops_test may be reset');
  return raw;
}
test('actual PostgreSQL + Express + worker + HTTP simulator: inbox, isolation, log, SSE, single-dispatch crash and reconciliation',{timeout:360000},async(t)=>{
  const dbUrl=isolatedDatabase(),db=createPool(dbUrl),appJwt=token(),control=token(),secret=token();
  const sim=createSimulator({appJwt,controlSecret:control,runsPerRepo:12,logBytes:fixtureLog()});
  sim.server.listen(0,'127.0.0.1');await once(sim.server,'listening');
  const simUrl='http://127.0.0.1:'+(sim.server.address() as AddressInfo).port;
  const env={...process.env,NODE_ENV:'test',APP_MODE:'local-simulated',DATABASE_URL:dbUrl,SESSION_SECRET:token(),GITHUB_WEBHOOK_SECRET:secret,GITHUB_APP_ID:'1',SIMULATOR_APP_JWT:appJwt,SIMULATOR_CONTROL_SECRET:control,SIMULATOR_URL:simUrl,RERUN_ENABLED:'true',DEMO_OPERATOR_PASSWORD:token(),DEMO_VIEWER_PASSWORD:token(),DEMO_OTHER_PASSWORD:token(),APP_ORIGIN:'http://127.0.0.1'};
  let worker:ChildProcess|undefined;const children:ChildProcess[]=[];
  t.after(async()=>{for(const child of children)if(child.exitCode===null&&child.signalCode===null){const done=once(child,'exit');child.kill('SIGKILL');await done;}sim.server.closeAllConnections();await new Promise<void>(resolve=>sim.server.close(()=>resolve()));await db.end();});
  // Explicit disposable DB only; migrations must already have been applied.
  await db.query('TRUNCATE users,installations,worker_heartbeat RESTART IDENTITY CASCADE');
  await seedLocal(db,env);
  const config=loadConfig(env),app=createApp(db,config,{webhook:webhookHandler(db,config)}),server=app.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;config.origin=origin;env.APP_ORIGIN=origin;
  t.after(async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));});
  function start(crash=''){const child=spawn(process.execPath,['--import','tsx','apps/worker/src/index.ts'],{env:{...env,RELAYOPS_TEST_CRASH_POINT:crash},stdio:['ignore','ignore','inherit']});children.push(child);worker=child;return child;}
  async function stop(){if(worker&&worker.exitCode===null&&worker.signalCode===null){const done=once(worker,'exit');worker.kill('SIGTERM');await done;}worker=undefined;}
  async function reclaim(){await db.query("UPDATE work_items SET lease_until=now()-interval '1 second' WHERE state='leased'");}
  async function login(name:'operator'|'viewer'|'other'){
    const password=env[name==='operator'?'DEMO_OPERATOR_PASSWORD':name==='viewer'?'DEMO_VIEWER_PASSWORD':'DEMO_OTHER_PASSWORD'];
    const r=await fetch(origin+'/api/v1/session',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({login:name,password})});
    assert.equal(r.status,200);const s=SessionResponse.parse(await r.json());const cookie=r.headers.get('set-cookie')?.split(';')[0];assert.ok(cookie);
    return {cookie,csrf:s.csrfToken};
  }
  type Auth=Awaited<ReturnType<typeof login>>;
  const root='/installations/101/repositories/501',other='/installations/102/repositories/502',restricted='/installations/101/repositories/503';
  async function api(a:Auth,path:string,body?:unknown,key?:string,headers:Record<string,string>={}){
    return fetch(origin+'/api/v1'+path,{method:body===undefined?'GET':'POST',headers:{cookie:a.cookie,...(body===undefined?{}:{origin,'content-type':'application/json','x-csrf-token':a.csrf}),...(key?{'idempotency-key':key}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
  }
  const detail=async(a:Auth,id:string)=>{const r=await api(a,root+'/runs/'+id);return r.ok?RunDetailResponse.parse(await r.json()):null;};
  async function deliver(raw:Buffer,guid=randomUUID(),signature=signWebhook(raw,secret)){
    return fetch(origin+'/hooks/github/v1',{method:'POST',headers:{'content-type':'application/json','x-github-delivery':guid,'x-github-event':'workflow_run','x-hub-signature-256':signature},body:new Uint8Array(raw)});
  }
  async function admit(a:Auth,id:string,key=randomUUID()){
    const d=await until(async()=>{const x=await detail(a,id);return x?.eligibility.allowed?x:null;},'eligible '+id);
    const input={expectedAttempt:d.eligibility.expectedAttempt,expectedVersion:d.eligibility.expectedVersion,mode:'failed_jobs',reason:'Verified local integration scenario'};
    const r=await api(a,root+'/runs/'+id+'/recoveries',input,key);assert.equal(r.status,202);return {recovery:Recovery.parse(await r.json()),input,key};
  }
  const recovery=async(a:Auth,id:string)=>Recovery.parse(await (await api(a,root+'/recoveries/'+id)).json());
  const ledger=(runId:string)=>sim.ledger.filter(x=>x.runId===runId).length;
  const op=await login('operator'),viewer=await login('viewer'),outsider=await login('other');
  start();
  await until(async()=>{const d=await detail(op,'81042');return d?.eligibility.allowed?d:null;},'provider sync and fresh failed run');
  assert.equal((await api(op,other+'/runs')).status,404);assert.equal((await api(op,restricted+'/runs')).status,404);assert.equal((await api(outsider,root+'/runs/81042')).status,404);
  const d=await detail(op,'81042');assert.ok(d);
  const input={expectedAttempt:d.eligibility.expectedAttempt,expectedVersion:d.eligibility.expectedVersion,mode:'failed_jobs',reason:'Local test'};
  assert.equal((await api(viewer,root+'/runs/81042/recoveries',input,randomUUID())).status,403);
  assert.equal((await api(op,root+'/runs/81042/recoveries',input,randomUUID(),{'x-csrf-token':'invalid'})).status,403);
  assert.equal((await api(op,other+'/runs/81042/recoveries',input,randomUUID())).status,404);
  // Pause worker to distinguish durable acceptance from projection and exercise process death.
  await stop();
  const raw=fixtureWebhook(sim.repos[0].runs[0]),guid=randomUUID();
  assert.equal((await deliver(raw,guid,'sha256='+'0'.repeat(64))).status,401);
  assert.equal((await deliver(raw,guid)).status,202);assert.equal((await deliver(raw,guid)).status,202);
  assert.equal((await deliver(Buffer.concat([raw,Buffer.from(' ')]),guid)).status,409);
  const pending=await one<{state:string;raw_body:Buffer}>(db,'SELECT state,raw_body FROM deliveries WHERE delivery_guid=$1',[guid]);assert.equal(pending?.state,'pending');assert.deepEqual(pending?.raw_body,raw);
  const crash=start('inbox_before_commit');assert.equal((await once(crash,'exit'))[0],97);
  assert.equal((await one<{state:string}>(db,'SELECT state FROM deliveries WHERE delivery_guid=$1',[guid]))?.state,'pending');
  await reclaim();start();
  await until(async()=>{const x=await one<{state:string}>(db,'SELECT state FROM deliveries WHERE delivery_guid=$1',[guid]);return x?.state==='processed'?true:null;},'inbox reclaimed');
  assert.equal((await one<{n:number}>(db,'SELECT count(*)::int n FROM deliveries WHERE delivery_guid=$1',[guid]))?.n,1);
  // Out-of-order signed event must not regress the completed attempt.
  const stale={...sim.repos[0].runs[0],status:'in_progress',conclusion:null,updated_at:new Date(Date.now()-300000).toISOString()};
  const staleGuid=randomUUID(),staleRaw=fixtureWebhook(stale);assert.equal((await deliver(staleRaw,staleGuid)).status,202);
  await until(async()=>{const x=await one<{state:string}>(db,'SELECT state FROM deliveries WHERE delivery_guid=$1',[staleGuid]);return x?.state==='processed'?true:null;},'stale delivery processed');assert.equal((await detail(op,'81042'))?.run.status,'completed');
  // Actual job hydration and 100k-line storage/search through HTTP simulator.
  const jobs=await until(async()=>{const r=await api(op,root+'/runs/81042/attempts/1/jobs');if(!r.ok)return null;const j=JobListResponse.parse(await r.json());return j.items.length?j:null;},'job hydration');
  const job=jobs.items.find(x=>x.conclusion==='failure');assert.ok(job);
  const log=root+'/runs/81042/attempts/1/jobs/'+job.jobId+'/log';
  assert.equal((await api(op,log+'/acquire',{})).status,202);
  const manifest=await until(async()=>{const r=await api(op,log);if(!r.ok)return null;const m=LogManifest.parse(await r.json());return ['ready','truncated'].includes(m.state)?m:null;},'retained log');
  assert.equal(manifest.lineCount,100000);assert.ok(manifest.revision);
  const lines=LogLinesResponse.parse(await (await api(op,log+'/lines?revision='+manifest.revision+'&start=73421&count=1')).json());assert.match(lines.lines[0].text,/ETIMEDOUT/);
  const found=LogSearchResponse.parse(await (await api(op,log+'/search?revision='+manifest.revision+'&q=ETIMEDOUT')).json());assert.deepEqual(found.lines,[73421]);
  assert.equal((await api(outsider,log+'/lines?revision='+manifest.revision)).status,404);
  // Real SSE catch-up using an earlier snapshot cursor, plus wrong-scope reset.
  const snapshot=RunListResponse.parse(await (await api(op,root+'/runs?status=all')).json());
  await transaction(db,async tx=>{const {emitChange}=await import('../../packages/domain/src/feed.ts');await emitChange(tx,{installationId:'101',repoId:'501'},'connection.changed',null,'501');});
  const ac=new AbortController();
  try{
    const res=await fetch(origin+'/api/v1'+root+'/events',{headers:{cookie:op.cookie,'Last-Event-ID':snapshot.cursor},signal:ac.signal});assert.equal(res.status,200);const reader=res.body!.getReader();let text='';
    const timer=setTimeout(()=>ac.abort(),10000);
    try{while(!text.includes('event: change')){const x=await reader.read();assert.ok(!x.done);text+=new TextDecoder().decode(x.value);}const id=text.match(/^id: (.+)$/m)?.[1];assert.ok(id);assert.equal(BigInt(decodeCursor(id).seq),BigInt(decodeCursor(snapshot.cursor).seq)+1n);}finally{clearTimeout(timer);await reader.cancel();}
  }finally{ac.abort();}
  const wrong=await api(op,root+'/events?cursor='+encodeURIComponent('v1.102.502.1.0'));assert.match(await wrong.text(),/event: reset/);
  // Normal accepted request and lost acknowledgement after effect, using real process crash.
  const first=await admit(op,'81042');const replay=await api(op,root+'/runs/81042/recoveries',first.input,first.key);assert.equal(replay.status,202);assert.equal(Recovery.parse(await replay.json()).id,first.recovery.id);
  const normal=await until(async()=>{const r=await recovery(op,first.recovery.id);return r.state==='resolved_success'?r:null;},'normal observed success',90000);assert.equal(normal.observedAttempt,2);assert.equal(ledger('81042'),1);
  await stop();
  sim.setFault('501','timeout_after_effect');
  const next=await admit(op,'81039');const competing=await api(op,root+'/runs/81039/recoveries',next.input,randomUUID());assert.equal(competing.status,409);
  const postCrash=start('after_post_before_ack');assert.equal((await once(postCrash,'exit'))[0],97);assert.equal(ledger('81039'),1);
  const interrupted=await recovery(op,next.recovery.id);assert.ok(interrupted.dispatchStartedAt);assert.equal(interrupted.ackAt,null);
  await reclaim();start();
  const recovered=await until(async()=>{const r=await recovery(op,next.recovery.id);return r.state==='resolved_success'?r:null;},'read-back after worker death',90000);
  assert.equal(recovered.observedAttempt,2);assert.equal(ledger('81039'),1);assert.equal(recovered.attribution,'unknown');
  // Marker committed but process dies before any POST: zero is valid, not permission to retransmit.
  await stop();sim.setFault('501','normal');
  const before=await admit(op,'81036');const markerCrash=start('after_dispatch_marker_before_post');assert.equal((await once(markerCrash,'exit'))[0],97);assert.equal(ledger('81036'),0);
  await reclaim();start();
  await until(async()=>{const r=await recovery(op,before.recovery.id);return r.state==='uncertain'?r:null;},'uncertain after marker death');
  // Expire test-only reconciliation clock rather than wait five minutes.
  await db.query('UPDATE recoveries SET deadline=now()-interval \'1 second\',next_check_at=now() WHERE id=$1',[before.recovery.id]);
  await until(async()=>{const r=await recovery(op,before.recovery.id);return r.state==='blocked_unknown'?r:null;},'blocked unknown');
  assert.equal((await api(op,root+'/runs/81036/recoveries',before.input,randomUUID())).status,409);
  assert.equal((await api(op,root+'/recoveries/'+before.recovery.id+'/recheck',{})).status,202);
  await sleep(2000);assert.equal(ledger('81036'),0);assert.equal((await recovery(op,before.recovery.id)).state,'blocked_unknown');
  assert.equal((await api(outsider,root+'/recoveries/'+before.recovery.id)).status,404);
  console.log(JSON.stringify({integration:'passed',normalPosts:ledger('81042'),lostAckPosts:ledger('81039'),beforeSendCrashPosts:ledger('81036'),logLines:manifest.lineCount}));
  await stop();
});
