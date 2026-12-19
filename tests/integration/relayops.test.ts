import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {spawn,execFileSync,type ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import type {AddressInfo} from 'node:net';
import {createPool,one,transaction} from '../../packages/db/src/db.ts';
import {loadConfig} from '../../packages/domain/src/runtime.ts';
import {claim,finish} from '../../apps/worker/src/queue.ts';
import {assertLease} from '../../packages/domain/src/work.ts';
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
  const sim=createSimulator({appJwt,controlSecret:control,runsPerRepo:15,logBytes:fixtureLog()});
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
  function start(crash='',overrides:Record<string,string>={}){const child=spawn(process.execPath,['--import','tsx','apps/worker/src/index.ts'],{env:{...env,...overrides,RELAYOPS_TEST_CRASH_POINT:crash},stdio:['ignore','ignore','inherit']});children.push(child);worker=child;return child;}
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
  async function deliver(raw:Buffer,guid=randomUUID(),signature=signWebhook(raw,secret),event='workflow_run'){
    return fetch(origin+'/hooks/github/v1',{method:'POST',headers:{'content-type':'application/json','x-github-delivery':guid,'x-github-event':event,'x-hub-signature-256':signature},body:new Uint8Array(raw)});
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
  assert.equal((await deliver(raw,randomUUID(),'')).status,401);
  assert.equal((await deliver(Buffer.from('{invalid'))).status,400);
  assert.equal((await deliver(Buffer.alloc(2*1024*1024+1,32))).status,413);
  const ignoredGuid=randomUUID();assert.equal((await deliver(Buffer.from('{}'),ignoredGuid,undefined,'ping')).status,202);
  const unknownGuid=randomUUID();const unknown=Buffer.from(JSON.stringify({action:'completed',installation:{id:999},repository:sim.repos[0].runs[0].repository,workflow_run:sim.repos[0].runs[0]}));
  assert.equal((await deliver(unknown,unknownGuid)).status,202);
  for(const id of [ignoredGuid,unknownGuid]){const row=await one<{state:string;raw_body:Buffer|null}>(db,'SELECT state,raw_body FROM deliveries WHERE delivery_guid=$1',[id]);assert.equal(row?.state,'ignored');assert.equal(row?.raw_body,null);}
  const concurrent=await Promise.all([deliver(raw,guid),deliver(raw,guid)]);assert.deepEqual(concurrent.map(r=>r.status),[202,202]);
  assert.equal((await deliver(Buffer.concat([raw,Buffer.from(' ')]),guid)).status,409);
  const pending=await one<{state:string;raw_body:Buffer}>(db,'SELECT state,raw_body FROM deliveries WHERE delivery_guid=$1',[guid]);assert.equal(pending?.state,'pending');assert.deepEqual(pending?.raw_body,raw);
  assert.equal((await one<{body_hash:string}>(db,'SELECT body_hash FROM deliveries WHERE delivery_guid=$1',[guid]))?.body_hash,createHash('sha256').update(raw).digest('hex'));
  const crash=start('inbox_before_commit');assert.equal((await once(crash,'exit'))[0],97);
  assert.equal((await one<{state:string}>(db,'SELECT state FROM deliveries WHERE delivery_guid=$1',[guid]))?.state,'pending');
  await reclaim();start();
  await until(async()=>{const x=await one<{state:string}>(db,'SELECT state FROM deliveries WHERE delivery_guid=$1',[guid]);return x?.state==='processed'?true:null;},'inbox reclaimed');
  assert.equal((await one<{n:number}>(db,'SELECT count(*)::int n FROM deliveries WHERE delivery_guid=$1',[guid]))?.n,1);
  // Out-of-order signed event must not regress the completed attempt.
  const stale={...sim.repos[0].runs[0],status:'in_progress',conclusion:null,updated_at:new Date(Date.now()-300000).toISOString()};
  const staleGuid=randomUUID(),staleRaw=fixtureWebhook(stale);assert.equal((await deliver(staleRaw,staleGuid)).status,202);
  await until(async()=>{const x=await one<{state:string}>(db,'SELECT state FROM deliveries WHERE delivery_guid=$1',[staleGuid]);return x?.state==='processed'?true:null;},'stale delivery processed');assert.equal((await detail(op,'81042'))?.run.status,'completed');
  // Same logical observation under a new delivery ID must not duplicate the
  // projected attempt/timeline. Also exercise process death after commit.
  await stop();
  const timelineCount=async()=> (await one<{n:number}>(db,"SELECT count(*)::int n FROM timeline WHERE installation_id=101 AND repo_id=501 AND run_id=81042 AND attempt_no=1 AND kind IN ('attempt.observed','attempt.corrected')"))?.n;
  const beforeDuplicate=await timelineCount(),duplicateGuid=randomUUID();
  assert.equal((await deliver(raw,duplicateGuid)).status,202);
  const afterCommit=start('inbox_after_commit');assert.equal((await once(afterCommit,'exit'))[0],97);
  assert.equal((await one<{state:string}>(db,'SELECT state FROM deliveries WHERE delivery_guid=$1',[duplicateGuid]))?.state,'processed');
  assert.equal(await timelineCount(),beforeDuplicate);
  await reclaim();start();
  await until(async()=>{const x=await one<{state:string}>(db,"SELECT state FROM work_items WHERE subject_key=$1 AND kind='inbox'",['1:'+duplicateGuid]);return x?.state==='done'?true:null;},'post-commit inbox reclaim');
  assert.equal(await timelineCount(),beforeDuplicate);
  await stop();
  const contradictionGuid=randomUUID(),contradictoryRun={...sim.repos[0].runs[0],conclusion:'success'},contradiction=fixtureWebhook(contradictoryRun);
  assert.equal((await deliver(contradiction,contradictionGuid)).status,202);
  const conflictCrash=start('inbox_after_commit');assert.equal((await once(conflictCrash,'exit'))[0],97);
  assert.equal((await one<{conflict:boolean}>(db,'SELECT conflict FROM runs WHERE installation_id=101 AND repo_id=501 AND run_id=81042'))?.conflict,true);
  assert.equal((await detail(op,'81042'))?.run.conclusion,'failure');
  await reclaim();start();
  await until(async()=>{const d=await detail(op,'81042');return d?.run.freshness==='fresh'&&d.run.conclusion==='failure'?true:null;},'contradiction resolved by actual provider readback');
  assert.equal(ledger('81042'),0);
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
  for(const suffix of ['', '/lines?revision='+manifest.revision,'/search?revision='+manifest.revision+'&q=ETIMEDOUT'])assert.equal((await api(op,log.replace('/runs/81042/','/runs/81039/')+suffix)).status,404);
  for(const path of [root+'/runs/81042/attempts/1/jobs',root+'/runs/81042/timeline',log,log+'/search?revision='+manifest.revision+'&q=ETIMEDOUT',root+'/events'])assert.equal((await api(outsider,path)).status,404);
  assert.equal((await api(op,log+'/lines?revision='+'0'.repeat(64))).status,409);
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
  // Simulate an unavailable database connection pool on real HTTP ingress.
  const closedPool=createPool(dbUrl);await closedPool.end();
  const unavailableServer=createApp(closedPool,config,{webhook:webhookHandler(closedPool,config)}).listen(0,'127.0.0.1');await once(unavailableServer,'listening');
  try{
    const lostGuid=randomUUID(),url='http://127.0.0.1:'+(unavailableServer.address() as AddressInfo).port;
    const failed=await fetch(url+'/hooks/github/v1',{method:'POST',headers:{'content-type':'application/json','x-github-delivery':lostGuid,'x-github-event':'workflow_run','x-hub-signature-256':signWebhook(raw,secret)},body:new Uint8Array(raw)});
    assert.equal(failed.status,503);assert.equal(await one(db,'SELECT delivery_guid FROM deliveries WHERE delivery_guid=$1',[lostGuid]),null);
  }finally{unavailableServer.closeAllConnections();await new Promise<void>(resolve=>unavailableServer.close(()=>resolve()));}
  // Normal accepted request and lost acknowledgement after effect, using real process crash.
  const first=await admit(op,'81042');const replay=await api(op,root+'/runs/81042/recoveries',first.input,first.key);assert.equal(replay.status,202);assert.equal(Recovery.parse(await replay.json()).id,first.recovery.id);
  assert.equal((await api(op,root+'/runs/81042/recoveries',{...first.input,reason:'Different local reason'},first.key)).status,409);
  const normal=await until(async()=>{const r=await recovery(op,first.recovery.id);return r.state==='resolved_success'?r:null;},'normal observed success',90000);assert.equal(normal.observedAttempt,2);assert.equal(ledger('81042'),1);
  await stop();
  sim.setFault('501','timeout_after_effect');
  const concurrentDetail=await detail(op,'81039');assert.ok(concurrentDetail?.eligibility.allowed);
  const competingInput={expectedAttempt:concurrentDetail.eligibility.expectedAttempt,expectedVersion:concurrentDetail.eligibility.expectedVersion,mode:'failed_jobs',reason:'Simultaneous local intent'};
  const admissions=await Promise.all([api(op,root+'/runs/81039/recoveries',competingInput,randomUUID()),api(op,root+'/runs/81039/recoveries',competingInput,randomUUID())]);
  assert.deepEqual(admissions.map(x=>x.status).sort(),[202,409]);
  const next={recovery:Recovery.parse(await admissions.find(x=>x.status===202)!.json())};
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
  // A revoked requester cannot cross preflight. Restore the local fixture grant
  // only after observing the durable no-send rejection.
  await stop();
  const revokedIntent=await admit(op,'81033');
  await db.query("UPDATE repo_grants SET active=false WHERE installation_id=101 AND repo_id=501 AND user_id=(SELECT id FROM users WHERE login='operator')");
  start();
  await until(async()=>{const r=await one<{state:string}>(db,'SELECT state FROM recoveries WHERE id=$1',[revokedIntent.recovery.id]);return r?.state==='rejected_no_send'?true:null;},'revoked requester preflight');
  assert.equal(ledger('81033'),0);
  await db.query("UPDATE repo_grants SET active=true WHERE installation_id=101 AND repo_id=501 AND user_id=(SELECT id FROM users WHERE login='operator')");
  await until(async()=>{const d=await detail(op,'81033');return d?.eligibility.allowed?d:null;},'revalidated failed source');
  await stop();
  const ack=await admit(op,'81033');
  const ackCrash=start('after_ack_before_observation');assert.equal((await once(ackCrash,'exit'))[0],97);
  assert.equal(ledger('81033'),1);assert.ok((await recovery(op,ack.recovery.id)).ackAt);
  await reclaim();start();
  await until(async()=>{const r=await recovery(op,ack.recovery.id);return r.state==='resolved_success'?r:null;},'post-ack crash reconciliation');
  assert.equal(ledger('81033'),1);
  // Rate-limit response after marker is ambiguous; respect Retry-After.
  await stop();sim.setFault('501','rate_limited');
  const limited=await admit(op,'81030');start();
  const uncertain=await until(async()=>{const r=await recovery(op,limited.recovery.id);return r.state==='uncertain'?r:null;},'rate limited uncertain');
  assert.equal(ledger('81030'),1);assert.ok(uncertain.nextCheckAt);assert.ok(Date.parse(uncertain.nextCheckAt)-Date.now()>45000);
  await db.query("UPDATE recoveries SET deadline=now()-interval '1 second',next_check_at=now() WHERE id=$1",[limited.recovery.id]);
  await until(async()=>{const r=await recovery(op,limited.recovery.id);return r.state==='blocked_unknown'?r:null;},'rate limited remains blocked');
  assert.equal(ledger('81030'),1);sim.setFault('501','normal');
  // Revoke an already-connected viewer, then verify expired sessions and stale scopes.
  const viewerSnap=RunListResponse.parse(await (await api(viewer,root+'/runs?status=all')).json());
  const streamAbort=new AbortController(),streamTimer=setTimeout(()=>streamAbort.abort(),10000);
  try{
    const response=await fetch(origin+'/api/v1'+root+'/events?cursor='+encodeURIComponent(viewerSnap.cursor),{headers:{cookie:viewer.cookie},signal:streamAbort.signal});
    assert.equal(response.status,200);const reader=response.body!.getReader();let received='';
    while(!received.includes('event: ready')){const part=await reader.read();assert.ok(!part.done);received+=new TextDecoder().decode(part.value);}
    await db.query("UPDATE repo_grants SET active=false WHERE installation_id=101 AND repo_id=501 AND user_id=(SELECT id FROM users WHERE login='viewer')");
    let closed=false;while(!closed){const part=await reader.read();closed=part.done;}assert.ok(closed);
  }finally{clearTimeout(streamTimer);streamAbort.abort();}
  assert.equal((await api(viewer,root+'/runs')).status,404);
  await db.query("UPDATE repo_grants SET active=true WHERE installation_id=101 AND repo_id=501 AND user_id=(SELECT id FROM users WHERE login='viewer')");
  await db.query("UPDATE sessions SET expires_at=now()-interval '1 second' WHERE user_id=(SELECT id FROM users WHERE login='viewer')");
  assert.equal((await api(viewer,root+'/runs')).status,401);
  await stop();
  await db.query("UPDATE repositories SET scope_checked_at=now()-interval '121 seconds' WHERE installation_id=101 AND repo_id=501");
  assert.equal((await api(op,root+'/runs')).status,503);
  start();await until(async()=>{const r=await api(op,root+'/runs');return r.status===200?true:null;},'scope revalidated');
  sim.revoke('502');
  await db.query("UPDATE repositories SET scope_checked_at=now()-interval '121 seconds' WHERE installation_id=102 AND repo_id=502");
  await until(async()=>{const r=await one<{active:boolean}>(db,'SELECT active FROM repositories WHERE installation_id=102 AND repo_id=502');return r?.active===false?true:null;},'provider revoked scope');
  assert.equal((await api(outsider,other+'/runs')).status,404);
  // Real claim/reclaim and fence rejection, with no competing fixture worker.
  await stop();
  const fenceId=randomUUID();await db.query("INSERT INTO work_items(id,kind,installation_id,repo_id,subject_key,next_at) VALUES($1::uuid,'recovery',101,501,$1::uuid::text,now()-interval '1 day')",[fenceId]);
  const staleLease=await claim(db);assert.equal(staleLease?.id,fenceId);assert.ok(staleLease);
  await db.query("UPDATE work_items SET lease_until=now()-interval '1 second' WHERE id=$1",[fenceId]);
  const currentLease=await claim(db);assert.equal(currentLease?.id,fenceId);assert.ok(currentLease);assert.notEqual(currentLease.fence,staleLease.fence);
  await assert.rejects(transaction(db,tx=>assertLease(tx,staleLease)),/lease_lost/);await finish(db,staleLease);
  await transaction(db,tx=>assertLease(tx,currentLease));await finish(db,currentLease);
  assert.equal((await one<{state:string}>(db,'SELECT state FROM work_items WHERE id=$1',[fenceId]))?.state,'done');
  // Backup/restore only inside the explicitly supplied disposable CI PostgreSQL
  // container, using a new random DB name. Never persist backup bytes as artifacts.
  const container=process.env.RELAYOPS_TEST_PG_CONTAINER;
  if(container){
    assert.match(container,/^[a-f0-9]{12,64}$/);
    const restoredName='relayops_restore_'+randomUUID().replaceAll('-','');
    const docker=(args:string[],input?:Buffer)=>execFileSync('docker',['exec',...(input?['-i']:[]),container,...args],{input,maxBuffer:64*1024*1024,timeout:60000});
    const restoreUrl=new URL(dbUrl);restoreUrl.pathname='/'+restoredName;
    docker(['createdb','-U','relayops',restoredName]);
    const restored=createPool(restoreUrl.href);
    try{
      const dump=docker(['pg_dump','-U','relayops','-Fc','relayops_test']);
      docker(['pg_restore','-U','relayops','--exit-on-error','-d',restoredName],dump);
      const marker=await one<{state:string;dispatch_started_at:Date;read_count:number}>(restored,'SELECT state,dispatch_started_at,read_count FROM recoveries WHERE id=$1',[before.recovery.id]);
      assert.equal(marker?.state,'blocked_unknown');assert.ok(marker?.dispatch_started_at);
      await restored.query('UPDATE recoveries SET next_check_at=now() WHERE id=$1',[before.recovery.id]);
      start('',{DATABASE_URL:restoreUrl.href,RERUN_ENABLED:'false'});
      await until(async()=>{const r=await one<{state:string;read_count:number;next_check_at:Date|null}>(restored,'SELECT state,read_count,next_check_at FROM recoveries WHERE id=$1',[before.recovery.id]);return r?.state==='blocked_unknown'&&r.read_count>marker!.read_count&&r.next_check_at===null?true:null;},'restored marker read-only reconciliation');
      assert.equal(ledger('81036'),0);assert.equal(ledger('81030'),1);
      console.log(JSON.stringify({backupRestore:'passed',restoredGuard:'blocked_unknown',reconciliation:'read_only',beforeSendPosts:0}));
    }finally{await stop();await restored.end();docker(['dropdb','-U','relayops',restoredName]);}
  }else console.log(JSON.stringify({backupRestore:'not_run',reason:'RELAYOPS_TEST_PG_CONTAINER not supplied'}));
  // Expiry is tested after backup so the restored DB contains the original log.
  await db.query("UPDATE repositories SET scope_checked_at=now() WHERE installation_id=101 AND repo_id=501");
  await db.query("UPDATE log_manifests SET expires_at=now()-interval '1 second' WHERE installation_id=101 AND repo_id=501 AND job_id=$1",[job.jobId]);
  assert.equal((await api(op,log+'/lines?revision='+manifest.revision)).status,410);
  console.log(JSON.stringify({extendedAcceptance:'passed',revokedPreflightPosts:0,postAckCrashPosts:1,rateLimitedPosts:1,staleFenceRejected:true,sessionExpiry:true,providerRevocation:true,logExpiry:true}));
  console.log(JSON.stringify({integration:'passed',normalPosts:ledger('81042'),lostAckPosts:ledger('81039'),beforeSendCrashPosts:ledger('81036'),logLines:manifest.lineCount}));
  await stop();
});
