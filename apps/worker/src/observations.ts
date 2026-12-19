import {Id,AttemptNumber,type Job} from '../../../packages/contracts/src/index.ts';
import type {Lease} from '../../../packages/domain/src/types.ts';
import {one,many,transaction,type Database,type Tx} from '../../../packages/db/src/db.ts';
import {getRepo,lockScope,scopeFresh,scopeParams} from '../../../packages/db/src/scoped-queries.ts';
import {assertLease,enqueue} from '../../../packages/domain/src/work.ts';
import {projectObservation} from '../../../packages/domain/src/projection.ts';
import {emitChange} from '../../../packages/domain/src/feed.ts';
import {decodeWorkflowWebhook,normalizeRun,normalizeJob} from '../../../packages/github/src/normalize.ts';
import {GitHubAdapter,ProviderError} from '../../../packages/github/src/adapter.ts';
import {crashPoint} from './faults.ts';
import {logEvent,type Config} from '../../../packages/domain/src/runtime.ts';
import {z} from 'zod';
export async function processInbox(db:Database,l:Lease,config:Config){
  const appId=Id.parse(l.payload.appId),guid=z.string().uuid().parse(l.payload.deliveryGuid);
  await transaction(db,async tx=>{
    await lockScope(tx,l);await assertLease(tx,l);
    const row=await one<{raw_body:Buffer|null;state:string;received_at:Date}>(tx,'SELECT raw_body,state,received_at FROM deliveries WHERE app_id=$1 AND delivery_guid=$2 AND installation_id=$3 AND repo_id=$4 FOR UPDATE',[appId,guid,...scopeParams(l)]);
    if(!row||row.state!=='pending')return;
    if(!row.raw_body)throw new Error('missing_inbox_body');
    const payload=decodeWorkflowWebhook(row.raw_body,row.received_at);
    if(payload.scope.installationId!==l.installationId||payload.scope.repoId!==l.repoId)throw new Error('inbox_scope_mismatch');
    await projectObservation(tx,payload.observation);
    await tx.query("UPDATE deliveries SET state='processed' WHERE app_id=$1 AND delivery_guid=$2",[appId,guid]);
    crashPoint(config,'inbox_before_commit');
  });
  crashPoint(config,'inbox_after_commit');
  logEvent('inbox.processed',{deliveryGuid:guid,workId:l.id,repoId:l.repoId});
}
export async function processScope(db:Database,adapter:GitHubAdapter,l:Lease){
  const r=await getRepo(db,l);if(!r||!r.active||!r.installation_active)return;
  try{
    const remote=await adapter.validateRepository(l);
    await transaction(db,async tx=>{const current=await lockScope(tx,l);await assertLease(tx,l);if(!current.active||!current.installation_active)return;
      await tx.query('UPDATE repositories SET scope_checked_at=now(),full_name=$3 WHERE installation_id=$1 AND repo_id=$2',[...scopeParams(l),remote.fullName]);
      await tx.query('UPDATE installations SET last_validated_at=now() WHERE id=$1',[l.installationId]);
      await emitChange(tx,l,'connection.changed',null,l.repoId);
    });
  }catch(e){
    if(!(e instanceof ProviderError)||!['provider_forbidden','provider_not_found'].includes(e.code))throw e;
    adapter.invalidate(l);
    await transaction(db,async tx=>{await lockScope(tx,l);await assertLease(tx,l);
      await tx.query('UPDATE repositories SET active=false,scope_epoch=scope_epoch+1 WHERE installation_id=$1 AND repo_id=$2',scopeParams(l));
      await tx.query('UPDATE repo_seq SET epoch=epoch+1 WHERE installation_id=$1 AND repo_id=$2',scopeParams(l));
      await tx.query(`UPDATE recoveries SET state=CASE WHEN dispatch_started_at IS NULL THEN 'rejected_no_send' ELSE 'blocked_unknown' END,next_check_at=NULL,error_code='scope_revoked',updated_at=now(),version=version+1 WHERE installation_id=$1 AND repo_id=$2 AND state IN ('queued','preflight','dispatching','acknowledged','uncertain','observing','blocked_unknown')`,scopeParams(l));
      await enqueue(tx,l,'retention','retention');
      await emitChange(tx,l,'scope.revoked',null,l.repoId);
    });
    logEvent('scope.revoked',{installationId:l.installationId,repoId:l.repoId});
  }
}
async function enqueueHistory(tx:Tx,l:Lease,runId:string,latest:number){
  const existing=await many<{attempt_no:number;coverage:string;status:string}>(tx,'SELECT attempt_no,coverage,status FROM attempts WHERE installation_id=$1 AND repo_id=$2 AND run_id=$3',[...scopeParams(l),runId]);
  const byAttempt=new Map(existing.map(x=>[x.attempt_no,x]));
  const start=Math.max(1,latest-49);
  for(let n=latest;n>=start;n--){
    const a=byAttempt.get(n);
    if(!a||a.coverage==='unknown'||a.status!=='completed')await enqueue(tx,l,'hydrate',runId+':'+n,{runId,attemptNo:n});
  }
}
export async function processSync(db:Database,adapter:GitHubAdapter,l:Lease){
  const r=await getRepo(db,l);if(!r||!scopeFresh(r))return;
  const cap=r.last_sync_at?50:500;let count=0,partial=false;
  const since=new Date(Date.now()-7*86400000).toISOString();
  for(let page=1;page<=5&&count<cap;page++){
    const result=await adapter.listRuns(l,r.full_name,since,page);
    const batch=result.runs.slice(0,cap-count).map(x=>normalizeRun(x,l,'sync'));
    await transaction(db,async tx=>{
      const current=await lockScope(tx,l);await assertLease(tx,l);if(!scopeFresh(current))throw new Error('scope_unverified');
      for(const o of batch){await projectObservation(tx,o);await enqueueHistory(tx,l,o.runId,o.attemptNo);}
    });
    count+=batch.length;partial=(result.totalCount??count)>count||result.runs.length>batch.length;
    if(result.runs.length<100||count>=cap)break;
  }
  await transaction(db,async tx=>{await lockScope(tx,l);await assertLease(tx,l);
    await tx.query('UPDATE repositories SET last_sync_at=now(),coverage=$3 WHERE installation_id=$1 AND repo_id=$2',[...scopeParams(l),partial?(r.last_sync_at?'recent_refresh_bounded':'partial_cap'):'complete_within_window']);
    await emitChange(tx,l,'connection.changed',null,l.repoId);
  });
  logEvent('sync.complete',{repoId:l.repoId,count,partial});
}
export async function processHydrate(db:Database,adapter:GitHubAdapter,l:Lease){
  const runId=Id.parse(l.payload.runId),n=AttemptNumber.parse(l.payload.attemptNo);
  const r=await getRepo(db,l);if(!r||!scopeFresh(r))return;
  let observation;
  try{observation=normalizeRun(await adapter.getAttempt(l,r.full_name,runId,n),l,'readback');}
  catch(e){if(e instanceof ProviderError&&e.code==='provider_not_found'){logEvent('attempt.unavailable',{repoId:l.repoId,runId,attempt:n});return;}throw e;}
  const jobs:Job[]=[];let partial=false;
  for(let page=1;page<=2;page++){const result=await adapter.listAttemptJobs(l,r.full_name,runId,n,page);jobs.push(...result.jobs.map(j=>normalizeJob(j,runId,n)));partial=(result.totalCount??jobs.length)>jobs.length;if(result.jobs.length<100)break;}
  await transaction(db,async tx=>{
    const current=await lockScope(tx,l);await assertLease(tx,l);if(!scopeFresh(current))return;
    const result=await projectObservation(tx,observation);if(result==='ignored')return;
    for(const j of jobs){
      await tx.query(`INSERT INTO jobs(installation_id,repo_id,run_id,attempt_no,job_id,name,status,conclusion,started_at,completed_at,steps) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
 ON CONFLICT(installation_id,repo_id,run_id,attempt_no,job_id) DO UPDATE SET name=EXCLUDED.name,status=EXCLUDED.status,conclusion=EXCLUDED.conclusion,started_at=COALESCE(EXCLUDED.started_at,jobs.started_at),completed_at=EXCLUDED.completed_at,steps=EXCLUDED.steps
 WHERE jobs.status<>'completed' OR EXCLUDED.status='completed'`,[...scopeParams(l),runId,n,j.jobId,j.name,j.status,j.conclusion,j.startedAt,j.completedAt,JSON.stringify(j.steps)]);
    }
    await tx.query('UPDATE attempts SET coverage=$5 WHERE installation_id=$1 AND repo_id=$2 AND run_id=$3 AND attempt_no=$4',[...scopeParams(l),runId,n,partial?'partial_cap':'complete_within_cap']);
    await emitChange(tx,l,'jobs.changed',runId,String(n));
  });
}
