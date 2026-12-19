import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {createPool,one,transaction} from '../../../packages/db/src/db.ts';
import {loadConfig,logEvent} from '../../../packages/domain/src/runtime.ts';
import {createProvider} from '../../../packages/github/src/factory.ts';
import {ProviderError} from '../../../packages/github/src/adapter.ts';
import {DomainError} from '../../../packages/domain/src/errors.ts';
import {lockScope} from '../../../packages/db/src/scoped-queries.ts';
import {assertLease} from '../../../packages/domain/src/work.ts';
import {claim,renew,finish,retry,dead,schedule} from './queue.ts';
import {processInbox,processScope,processSync,processHydrate} from './observations.ts';
import {processLog,processRetention,setLogError} from './logs.ts';
import {processRecovery,handleRecoveryFailure} from './recovery.ts';
const config=loadConfig(),db=createPool(config.databaseUrl),adapter=createProvider(config),workerId=randomUUID();
let stopping=false;for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{stopping=true;});
let lastSchedule=0,lastRetention=0,lastHeartbeat=0;
async function heartbeat(){
  await db.query('INSERT INTO worker_heartbeat(worker_id,seen_at) VALUES($1,now()) ON CONFLICT(worker_id) DO UPDATE SET seen_at=now()',[workerId]);
  const m=await one<{pending:number;dead:number;lag:number|null;unknown:number}>(db,`SELECT (SELECT count(*)::int FROM work_items WHERE state IN ('pending','leased')) pending,(SELECT count(*)::int FROM work_items WHERE state='dead') dead,(SELECT EXTRACT(EPOCH FROM now()-min(created_at))::float8 FROM work_items WHERE state IN ('pending','leased') AND next_at<=now()) lag,(SELECT count(*)::int FROM recoveries WHERE state IN ('uncertain','blocked_unknown')) unknown`);
  logEvent('worker.heartbeat',{workerId,pending:m?.pending??0,dead:m?.dead??0,lagSeconds:m?.lag??null,unknown:m?.unknown??0});
}
logEvent('worker.started',{workerId,mode:config.mode});
while(!stopping){
  try{
    const now=Date.now();
    if(now-lastHeartbeat>=15000){await heartbeat();lastHeartbeat=now;}
    if(now-lastSchedule>=1000){const retention=now-lastRetention>=300000;await schedule(db,retention);lastSchedule=now;if(retention)lastRetention=now;}
    const lease=await claim(db);if(!lease){await sleep(250);continue;}
    const started=Date.now();
    const timer=setInterval(()=>{void renew(db,lease).then(ok=>{if(!ok)logEvent('worker.lease_lost',{workId:lease.id});}).catch(()=>logEvent('worker.lease_renew_failed',{workId:lease.id}));},8000);
    try{
      switch(lease.kind){
        case 'inbox':await processInbox(db,lease,config);break;
        case 'scope':await processScope(db,adapter,lease);break;
        case 'sync':await processSync(db,adapter,lease);break;
        case 'hydrate':await processHydrate(db,adapter,lease);break;
        case 'log':await processLog(db,adapter,lease);break;
        case 'retention':await processRetention(db,lease);break;
        case 'recovery':await processRecovery(db,adapter,lease,config);break;
      }
      await finish(db,lease);logEvent('worker.item_done',{workId:lease.id,repoId:lease.repoId,kind:lease.kind,durationMs:Date.now()-started});
    }catch(e){
      const code=e instanceof ProviderError||e instanceof DomainError?e.code:'work_failed';
      const delay=e instanceof ProviderError&&e.retryAfter?e.retryAfter:Math.min(60,2**Math.min(lease.tries,5));
      logEvent('worker.item_failed',{workId:lease.id,repoId:lease.repoId,kind:lease.kind,code,tries:lease.tries});
      if(lease.kind==='recovery'){
        const result=await handleRecoveryFailure(db,lease,code).catch(()=>null);
        if(result==='done')await finish(db,lease);else await retry(db,lease,code,delay);
      }else if(lease.tries>=3){
        if(lease.kind==='log')await setLogError(db,lease,code,'error').catch(()=>{});
        if(lease.kind==='inbox')await transaction(db,async tx=>{await lockScope(tx,lease);await assertLease(tx,lease);await tx.query("UPDATE deliveries SET state='dead',error_code=$3 WHERE app_id=$1 AND delivery_guid=$2 AND state='pending'",[lease.payload.appId,lease.payload.deliveryGuid,code]);}).catch(()=>{});
        await dead(db,lease,code);
      }else await retry(db,lease,code,delay);
    }finally{clearInterval(timer);}
    // Yield CPU and database capacity between bulk hydration jobs; recovery,
    // scope checks, inbox and selected-log work retain their higher priority.
    if(lease.kind==='hydrate')await sleep(15);
  }catch(e){logEvent('worker.loop_error',{errorClass:e instanceof Error?e.name:'Unknown'});await sleep(1000);}
}
await db.end();logEvent('worker.stopped',{workerId});
