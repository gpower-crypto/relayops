import {z} from 'zod';
import type {Lease,Observation} from '../../../packages/domain/src/types.ts';
import type {RecoveryState} from '../../../packages/contracts/src/index.ts';
import {one,transaction,type Database,type Tx,type Queryable} from '../../../packages/db/src/db.ts';
import {getRepo,lockScope,requireScope,requireRun,scopeFresh,scopeParams} from '../../../packages/db/src/scoped-queries.ts';
import {assertLease,enqueue} from '../../../packages/domain/src/work.ts';
import {emitChange} from '../../../packages/domain/src/feed.ts';
import {addTimeline} from '../../../packages/domain/src/timeline.ts';
import {projectObservation,reconcileObservation} from '../../../packages/domain/src/projection.ts';
import {GitHubAdapter,ProviderError,type Token} from '../../../packages/github/src/adapter.ts';
import {normalizeRun} from '../../../packages/github/src/normalize.ts';
import {DomainError} from '../../../packages/domain/src/errors.ts';
import {logEvent,type Config} from '../../../packages/domain/src/runtime.ts';
import {crashPoint} from './faults.ts';
type Row={id:string;run_id:string;source_attempt:number;requested_by:string;state:RecoveryState;dispatch_started_at:Date|null;ack_at:Date|null;observed_attempt:number|null;created_at:Date;deadline:Date|null;observed_deadline:Date|null;next_check_at:Date|null;read_count:number;version:string;error_code:string|null};
const terminal=new Set<RecoveryState>(['resolved_success','resolved_failure','rejected_no_send']);
const recoveryId=(l:Lease)=>z.string().uuid().parse(l.payload.recoveryId);
async function row(q:Queryable,l:Lease,lock=false){
  const r=await one<Row>(q,'SELECT * FROM recoveries WHERE installation_id=$1 AND repo_id=$2 AND id=$3'+(lock?' FOR UPDATE':''),[...scopeParams(l),recoveryId(l)]);
  if(!r)throw new Error('recovery_missing');return r;
}
async function withRecovery<T>(db:Database,l:Lease,fn:(tx:Tx,r:Row)=>Promise<T>){
  return transaction(db,async tx=>{
    await lockScope(tx,l);const initial=await row(tx,l);await requireRun(tx,l,initial.run_id,true);await assertLease(tx,l);const r=await row(tx,l,true);return fn(tx,r);
  });
}
async function record(tx:Tx,l:Lease,r:Row,state:RecoveryState,code:string|null,next:Date|null,ack=false){
  const changed=await one<{version:string}>(tx,`UPDATE recoveries SET state=$2,error_code=$3,next_check_at=$4,ack_at=CASE WHEN $5 THEN COALESCE(ack_at,now()) ELSE ack_at END,updated_at=now(),version=version+1 WHERE id=$1 RETURNING version`,[r.id,state,code,next,ack]);
  const label=state==='preflight'?'Recovery authorization and provider preflight':state==='rejected_no_send'?'Recovery rejected before dispatch':state==='acknowledged'?'GitHub acknowledged the request; awaiting execution observation':state==='uncertain'?'Rerun outcome uncertain; no repeat mutation':state==='blocked_unknown'?'Reconciliation budget exhausted or access unavailable; rerun remains blocked':state;
  await addTimeline(tx,l,r.run_id,r.source_attempt,'relayops','recovery.'+state,'recovery:'+r.id+':'+changed!.version,label,new Date(),{recoveryId:r.id,state,code});
  await emitChange(tx,l,'recovery.changed',r.run_id,r.id,changed!.version);
}
async function reconcileStored(tx:Tx,l:Lease,r:Row){
  if(r.observed_attempt===null)return;
  const a=await one<{status:string;conclusion:string|null;source:string}>(tx,'SELECT status,conclusion,source FROM attempts WHERE installation_id=$1 AND repo_id=$2 AND run_id=$3 AND attempt_no=$4',[...scopeParams(l),r.run_id,r.observed_attempt]);
  if(a)await reconcileObservation(tx,l,r.run_id,r.observed_attempt,a.status,a.conclusion,a.source);
}
async function reject(db:Database,l:Lease,code:string){
  await withRecovery(db,l,async(tx,r)=>{if(terminal.has(r.state))return;if(r.dispatch_started_at){if(r.state==='dispatching')await record(tx,l,r,'uncertain',code,new Date());return;}await record(tx,l,r,'rejected_no_send',code,null);});
}
async function checkLocal(q:Queryable,l:Lease,r:Row,writesEnabled:boolean){
  if(!writesEnabled)throw new DomainError(403,'writes_disabled','Recovery writes disabled');
  const repo=await requireScope(q,l,r.requested_by,true);
  const local=await requireRun(q,l,r.run_id);
  const current=await one<{status:string;conclusion:string|null;allowlisted:boolean;head_sha:string}>(q,`SELECT a.status,a.conclusion,x.head_sha,EXISTS(SELECT 1 FROM workflow_allowlist w WHERE w.installation_id=x.installation_id AND w.repo_id=x.repo_id AND w.workflow_id=x.workflow_id AND w.active) allowlisted
 FROM runs x JOIN attempts a ON a.installation_id=x.installation_id AND a.repo_id=x.repo_id AND a.run_id=x.run_id AND a.attempt_no=x.latest_attempt WHERE x.installation_id=$1 AND x.repo_id=$2 AND x.run_id=$3`,[...scopeParams(l),r.run_id]);
  if(!current||!current.allowlisted)throw new DomainError(409,'workflow_not_allowlisted','Workflow not allowlisted');
  if(local.latest_attempt!==r.source_attempt||current.status!=='completed'||current.conclusion!=='failure'||local.conflict||r.source_attempt>50||Date.now()-local.created_at.getTime()>=30*86400000)throw new DomainError(409,'stale_run','Current attempt is not eligible');
  return {repo,local,headSha:current.head_sha};
}
async function beginPreflight(db:Database,l:Lease){
  return withRecovery(db,l,async(tx,r)=>{
    if(r.dispatch_started_at||terminal.has(r.state))return false;
    if(r.state==='queued')await record(tx,l,r,'preflight',null,new Date());
    return r.state==='queued'||r.state==='preflight';
  });
}
async function persistMarker(db:Database,l:Lease,config:Config,observation:Observation,canonicalName:string){
  return withRecovery(db,l,async(tx,r)=>{
    if(r.state!=='preflight'||r.dispatch_started_at)return false;
    const current=await checkLocal(tx,l,r,config.writesEnabled);
    if(observation.runId!==r.run_id||observation.attemptNo!==r.source_attempt||observation.status!=='completed'||observation.conclusion!=='failure'||observation.headSha!==current.headSha||observation.workflowId!==current.local.workflow_id){
      await projectObservation(tx,observation);
      await record(tx,l,r,'rejected_no_send','provider_state_changed',null);return false;
    }
    await projectObservation(tx,observation);
    // Recheck after projection and before the irreversible local marker.
    await checkLocal(tx,l,r,config.writesEnabled);
    await tx.query('UPDATE repositories SET full_name=$3,scope_checked_at=now() WHERE installation_id=$1 AND repo_id=$2',[...scopeParams(l),canonicalName]);
    const marked=await one<{version:string}>(tx,`UPDATE recoveries SET dispatch_started_at=now(),state='dispatching',deadline=now()+interval '5 minutes',read_count=0,next_check_at=now(),updated_at=now(),version=version+1 WHERE id=$1 AND state='preflight' AND dispatch_started_at IS NULL RETURNING version`,[r.id]);
    if(!marked)return false;
    await addTimeline(tx,l,r.run_id,r.source_attempt,'relayops','recovery.dispatching','recovery:'+r.id+':'+marked.version,'Single-dispatch marker committed before provider call',new Date(),{recoveryId:r.id});
    await emitChange(tx,l,'recovery.changed',r.run_id,r.id,marked.version);
    return true;
  });
}
async function stillAllowedToInvoke(db:Database,l:Lease,config:Config){
  return withRecovery(db,l,async(tx,r)=>{
    if(r.state!=='dispatching'||!r.dispatch_started_at||r.observed_attempt!==null)return false;
    try{await checkLocal(tx,l,r,config.writesEnabled);return true;}catch{return false;}
  });
}
async function outcome(db:Database,l:Lease,result:{kind:'accepted'|'ambiguous';code?:string;retryAfter?:number}){
  await withRecovery(db,l,async(tx,r)=>{
    if(r.state!=='dispatching'||!r.dispatch_started_at)return;
    const next=new Date(Date.now()+1000*(result.retryAfter??0));
    await record(tx,l,r,result.kind==='accepted'?'acknowledged':'uncertain',result.kind==='accepted'?null:result.code??'provider_result_unknown',next,result.kind==='accepted');
    await reconcileStored(tx,l,await row(tx,l,true));
  });
}
async function preflightAndDispatch(db:Database,adapter:GitHubAdapter,l:Lease,config:Config){
  if(!await beginPreflight(db,l))return;
  const r=await row(db,l);let token:Token,remote:Observation,name:string;
  try{
    const local=await checkLocal(db,l,r,config.writesEnabled);
    token=await adapter.issueRepoToken(l,'write',true);
    const validated=await adapter.validateRepository(l,token);name=validated.fullName;
    const workflow=await adapter.getWorkflow(l,name,local.local.workflow_id,token);
    if(workflow.state!=='active'){await reject(db,l,'workflow_not_active');return;}
    remote=normalizeRun(await adapter.getRun(l,name,r.run_id,token),l,'readback');
  }catch(e){
    if(e instanceof DomainError||e instanceof ProviderError&&['provider_forbidden','provider_not_found','provider_identity_mismatch'].includes(e.code)){await reject(db,l,e.code);return;}
    if(l.tries>=3||Date.now()-r.created_at.getTime()>=60000){await reject(db,l,'preflight_unavailable');return;}
    throw e;
  }
  let marked=false;
  try{marked=await persistMarker(db,l,config,remote,name);}catch(e){if(e instanceof DomainError){await reject(db,l,e.code);return;}throw e;}
  if(!marked)return;
  crashPoint(config,'after_dispatch_marker_before_post');
  // There is exactly one path to this call: the claimant that committed a new marker.
  // No restart, retry, or read-back path can invoke this mutation.
  if(!await stillAllowedToInvoke(db,l,config)){await outcome(db,l,{kind:'ambiguous',code:'dispatch_precondition_changed'});return;}
  logEvent('recovery.dispatch',{recoveryId:r.id,repoId:l.repoId,runId:r.run_id,sourceAttempt:r.source_attempt});
  const result=await adapter.rerunFailedJobsOnce(l,name,r.run_id,token);
  crashPoint(config,'after_post_before_ack');
  await outcome(db,l,result);
  crashPoint(config,'after_ack_before_observation');
}
const scheduleSeconds=[0,2,5,10,20,40,60,120];
function budgetExhausted(r:Row,now=Date.now()){
  if(r.observed_attempt!==null)return !r.observed_deadline||now>=r.observed_deadline.getTime();
  return r.read_count>=8||!r.deadline||now>=r.deadline.getTime();
}
function nextRead(r:Row,retryAfter=0){
  const now=Date.now();
  if(r.observed_attempt!==null)return new Date(now+1000*Math.max(15,Math.min(60,15*Math.ceil(r.read_count/4)),retryAfter));
  const offset=scheduleSeconds[Math.min(r.read_count,scheduleSeconds.length-1)];
  return new Date(Math.max(now+200,now+1000*retryAfter,(r.dispatch_started_at?.getTime()??now)+1000*offset));
}
async function takeReadBudget(db:Database,l:Lease){
  return withRecovery(db,l,async(tx,r)=>{
    if(terminal.has(r.state)||!r.dispatch_started_at||!r.next_check_at||r.next_check_at.getTime()>Date.now())return null;
    const manual=r.state==='blocked_unknown';
    if(!manual&&budgetExhausted(r)){await record(tx,l,r,'blocked_unknown','reconciliation_budget_exhausted',null);return null;}
    await tx.query('UPDATE recoveries SET read_count=read_count+1,last_check_at=now(),updated_at=now() WHERE id=$1',[r.id]);
    return {r:await row(tx,l,true),manual};
  });
}
async function readback(db:Database,adapter:GitHubAdapter,l:Lease){
  const taken=await takeReadBudget(db,l);if(!taken)return;const {r,manual}=taken;
  let observed:Observation[]=[];let errorCode:string|null=null,retryAfter=0;
  try{
    const repo=await getRepo(db,l);
    if(!repo||!repo.active||!repo.installation_active)throw new ProviderError('scope_revoked',403);
    if(!scopeFresh(repo))throw new ProviderError('scope_unverified');
    const latest=normalizeRun(await adapter.getRun(l,repo.full_name,r.run_id),l,'readback');
    observed=[latest];
    if(r.observed_attempt!==null&&latest.attemptNo!==r.observed_attempt)observed.push(normalizeRun(await adapter.getAttempt(l,repo.full_name,r.run_id,r.observed_attempt),l,'readback'));
  }catch(e){errorCode=e instanceof ProviderError?e.code:'provider_read_failed';retryAfter=e instanceof ProviderError?e.retryAfter??0:0;}
  await withRecovery(db,l,async(tx,current)=>{
    if(terminal.has(current.state))return;
    if(errorCode==='scope_revoked'||errorCode==='provider_forbidden'){
      await record(tx,l,current,'blocked_unknown',errorCode,null);
      await enqueue(tx,l,'scope','scope');return;
    }
    for(const o of observed){await projectObservation(tx,o);await enqueue(tx,l,'hydrate',o.runId+':'+o.attemptNo,{runId:o.runId,attemptNo:o.attemptNo});}
    const updated=await row(tx,l,true);
    if(terminal.has(updated.state))return;
    if(manual&&updated.state==='blocked_unknown'){await record(tx,l,updated,'blocked_unknown',errorCode??'outcome_still_unknown',null);return;}
    if(budgetExhausted(updated)){await record(tx,l,updated,'blocked_unknown',errorCode??'reconciliation_budget_exhausted',null);return;}
    const next=nextRead(updated,retryAfter);const deadline=updated.observed_attempt!==null?updated.observed_deadline:updated.deadline;
    if(deadline&&next>deadline){await record(tx,l,updated,'blocked_unknown',errorCode??'reconciliation_budget_exhausted',null);return;}
    await tx.query('UPDATE recoveries SET next_check_at=$2,error_code=$3,updated_at=now(),version=version+1 WHERE id=$1',[updated.id,next,errorCode]);
    await emitChange(tx,l,'recovery.changed',updated.run_id,updated.id);
  });
  logEvent('recovery.readback',{recoveryId:r.id,repoId:l.repoId,readCount:r.read_count,outcome:errorCode??'observed'});
}
export async function processRecovery(db:Database,adapter:GitHubAdapter,l:Lease,config:Config){
  const r=await row(db,l);
  if(terminal.has(r.state))return;
  if(!r.dispatch_started_at){await preflightAndDispatch(db,adapter,l,config);return;}
  if(r.state==='dispatching'){
    // This lease did not create the marker. Even a crash before network send is uncertain.
    await withRecovery(db,l,async(tx,current)=>{
      if(current.state==='dispatching'&&current.dispatch_started_at){await record(tx,l,current,'uncertain','worker_interrupted',new Date());await reconcileStored(tx,l,await row(tx,l,true));}
    });
  }
  await readback(db,adapter,l);
}
export async function handleRecoveryFailure(db:Database,l:Lease,code:string){
  return withRecovery(db,l,async(tx,r)=>{
    if(terminal.has(r.state))return 'done' as const;
    if(!r.dispatch_started_at){
      if(l.tries>=3||Date.now()-r.created_at.getTime()>=60000){await record(tx,l,r,'rejected_no_send',code,null);return 'done' as const;}
      return 'retry' as const;
    }
    if(r.state==='dispatching'){await record(tx,l,r,'uncertain',code,new Date());return 'done' as const;}
    if(r.state==='blocked_unknown'||budgetExhausted(r)){await record(tx,l,r,'blocked_unknown',code,null);return 'done' as const;}
    await tx.query('UPDATE recoveries SET next_check_at=now()+interval \'5 seconds\',error_code=$2,updated_at=now() WHERE id=$1',[r.id,code]);return 'done' as const;
  });
}
