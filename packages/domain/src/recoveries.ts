import {createHash,randomUUID} from 'node:crypto';
import type {Scope,Role,RecoveryInput,Recovery,RecoveryState,Status,Conclusion} from '../../contracts/src/index.ts';
import {one,many,type Tx,type Queryable} from '../../db/src/db.ts';
import {scopeParams,requireScope,requireRun,iso,requiredIso,scopeFresh,type RepoRow} from '../../db/src/scoped-queries.ts';
import {eligibilityReason} from './policy.ts';
import {notFound,conflict,forbidden,DomainError} from './errors.ts';
import {activeRecoverySql} from './projection.ts';
import {enqueue} from './work.ts';
import {addTimeline} from './timeline.ts';
import {emitChange} from './feed.ts';
type RecoveryRow={id:string;run_id:string;source_attempt:number;expected_version:string;requested_by:string;login:string;reason:string|null;state:RecoveryState;created_at:Date;updated_at:Date;dispatch_started_at:Date|null;ack_at:Date|null;observed_attempt:number|null;observed_status:Status|null;observed_conclusion:Conclusion;observation_source:string|null;last_check_at:Date|null;next_check_at:Date|null;deadline:Date|null;error_code:string|null;last_recheck_at:Date|null;version:string};
const recoverySelect=`SELECT r.*,u.login,a.status observed_status,a.conclusion observed_conclusion FROM recoveries r JOIN users u ON u.id=r.requested_by LEFT JOIN attempts a ON a.installation_id=r.installation_id AND a.repo_id=r.repo_id AND a.run_id=r.run_id AND a.attempt_no=r.observed_attempt`;
export function recoveryDto(r:RecoveryRow):Recovery{return {id:r.id,runId:r.run_id,sourceAttempt:r.source_attempt,expectedVersion:r.expected_version,mode:'failed_jobs',requestedBy:{id:r.requested_by,displayName:r.login},reason:r.reason,state:r.state,createdAt:requiredIso(r.created_at),updatedAt:requiredIso(r.updated_at),dispatchStartedAt:iso(r.dispatch_started_at),ackAt:iso(r.ack_at),observedAttempt:r.observed_attempt,observedStatus:r.observed_status,observedConclusion:r.observed_conclusion,observationSource:r.observation_source,lastCheckAt:iso(r.last_check_at),nextCheckAt:iso(r.next_check_at),deadline:iso(r.deadline),errorCode:r.error_code,canRecheckAt:r.state==='blocked_unknown'?new Date((r.last_recheck_at?.getTime()??Date.now()-60000)+60000).toISOString():null,attribution:'unknown',version:r.version};}
export async function getRecovery(q:Queryable,s:Scope,id:string){const row=await one<RecoveryRow>(q,recoverySelect+' WHERE r.installation_id=$1 AND r.repo_id=$2 AND r.id=$3',[...scopeParams(s),id]);if(!row)throw notFound();return recoveryDto(row);}
export async function listRecoveries(q:Queryable,s:Scope,opts:{runId?:string;state?:string;limit?:number;before?:{createdAt:string;id:string}}={}){
  const params:unknown[]=[...scopeParams(s)];let sql=recoverySelect+' WHERE r.installation_id=$1 AND r.repo_id=$2';
  if(opts.runId){params.push(opts.runId);sql+=' AND r.run_id=$'+params.length;}
  if(opts.state){params.push(opts.state);sql+=' AND r.state=$'+params.length;}
  if(opts.before){params.push(opts.before.createdAt,opts.before.id);sql+=' AND (r.created_at,r.id)<($'+(params.length-1)+'::timestamptz,$'+params.length+'::uuid)';}
  params.push(opts.limit??50);return (await many<RecoveryRow>(q,sql+' ORDER BY r.created_at DESC,r.id DESC LIMIT $'+params.length,params)).map(recoveryDto);
}
export async function getActiveRecovery(q:Queryable,s:Scope,runId:string){
  const r=await one<RecoveryRow>(q,recoverySelect+` WHERE r.installation_id=$1 AND r.repo_id=$2 AND r.run_id=$3 AND r.state IN ${activeRecoverySql}`,[...scopeParams(s),runId]);return r?recoveryDto(r):null;
}
type AdmissionRow={latest_attempt:number;version:string;created_at:Date;observed_at:Date;conflict:boolean;status:Status;conclusion:Conclusion;allowlisted:boolean;active_recovery:boolean;dispatched:boolean};
export async function readEligibility(q:Queryable,s:Scope,runId:string,repo:RepoRow&{role:Role},writesEnabled:boolean,input?:RecoveryInput){
  const r=await one<AdmissionRow>(q,`SELECT r.latest_attempt,r.version,r.created_at,r.observed_at,r.conflict,a.status,a.conclusion,
 EXISTS(SELECT 1 FROM workflow_allowlist w WHERE w.installation_id=r.installation_id AND w.repo_id=r.repo_id AND w.workflow_id=r.workflow_id AND w.active) allowlisted,
 EXISTS(SELECT 1 FROM recoveries x WHERE x.installation_id=r.installation_id AND x.repo_id=r.repo_id AND x.run_id=r.run_id AND x.state IN ${activeRecoverySql}) active_recovery,
 EXISTS(SELECT 1 FROM recoveries x WHERE x.installation_id=r.installation_id AND x.repo_id=r.repo_id AND x.run_id=r.run_id AND x.source_attempt=r.latest_attempt AND x.dispatch_started_at IS NOT NULL) dispatched
 FROM runs r JOIN attempts a ON a.installation_id=r.installation_id AND a.repo_id=r.repo_id AND a.run_id=r.run_id AND a.attempt_no=r.latest_attempt WHERE r.installation_id=$1 AND r.repo_id=$2 AND r.run_id=$3`,[...scopeParams(s),runId]);
  if(!r)throw notFound();
  const now=Date.now();const reason=eligibilityReason({role:repo.role,scopeFresh:scopeFresh(repo,now),providerFresh:now-r.observed_at.getTime()<=120000,conflict:r.conflict,allowlisted:r.allowlisted,status:r.status,conclusion:r.conclusion,createdAt:requiredIso(r.created_at),attempt:r.latest_attempt,activeRecovery:r.active_recovery,dispatched:r.dispatched,version:r.version,expectedAttempt:input?.expectedAttempt,expectedVersion:input?.expectedVersion,now,writesEnabled});
  return {allowed:reason==='eligible',reasonCode:reason,checkedAt:new Date(now).toISOString(),expectedAttempt:r.latest_attempt,expectedVersion:r.version};
}
export async function admitRecovery(tx:Tx,s:Scope,runId:string,userId:string,key:string,input:RecoveryInput,writesEnabled:boolean){
  // Serialize the actor/key even when a caller races two repositories. Never return other-scope details.
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[userId+':'+key]);
  const repo=await requireScope(tx,s,userId,true,true);
  await requireRun(tx,s,runId,true);
  const hash=createHash('sha256').update(JSON.stringify([s.installationId,s.repoId,runId,input.expectedAttempt,input.expectedVersion,input.mode,input.reason])).digest('hex');
  const previous=await one<{id:string;request_hash:string}>(tx,'SELECT id,request_hash FROM recoveries WHERE requested_by=$1 AND request_key=$2',[userId,key]);
  if(previous){if(previous.request_hash!==hash)throw conflict('idempotency_conflict','The request key is already bound to a different request.');return getRecovery(tx,s,previous.id);}
  const e=await readEligibility(tx,s,runId,repo,writesEnabled,input);
  if(!e.allowed){
    if(e.reasonCode==='action_forbidden'||e.reasonCode==='writes_disabled')throw forbidden();
    const active=e.reasonCode==='recovery_active'?await getActiveRecovery(tx,s,runId):null;
    throw conflict(e.reasonCode,'This run is not eligible for a new recovery. Refresh the observed state.',active?{recoveryId:active.id}:undefined);
  }
  const id=randomUUID();
  await tx.query(`INSERT INTO recoveries(id,installation_id,repo_id,run_id,source_attempt,expected_version,requested_by,reason,request_key,request_hash,state,next_check_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'queued',now())`,[id,...scopeParams(s),runId,input.expectedAttempt,input.expectedVersion,userId,input.reason,key,hash]);
  await enqueue(tx,s,'recovery',id,{recoveryId:id});
  await addTimeline(tx,s,runId,input.expectedAttempt,'relayops','recovery.requested','recovery:'+id+':1','Recovery intent recorded; not yet submitted to GitHub',new Date(),{recoveryId:id});
  await emitChange(tx,s,'recovery.changed',runId,id,'1');
  return getRecovery(tx,s,id);
}
export async function requestRecheck(tx:Tx,s:Scope,id:string,userId:string){
  await requireScope(tx,s,userId,true,true);
  const r=await one<{run_id:string;state:string;source_attempt:number;dispatch_started_at:Date|null;last_recheck_at:Date|null}>(tx,'SELECT run_id,state,source_attempt,dispatch_started_at,last_recheck_at FROM recoveries WHERE installation_id=$1 AND repo_id=$2 AND id=$3 FOR UPDATE',[...scopeParams(s),id]);
  if(!r)throw notFound();if(r.state!=='blocked_unknown'||!r.dispatch_started_at)throw conflict('recheck_unavailable','Read-only recheck is available after the automatic reconciliation budget.');
  const count=await one<{count:number}>(tx,`SELECT count(*)::int count FROM recovery_rechecks WHERE recovery_id=$1 AND requested_at>now()-interval '1 hour'`,[id]);
  if((r.last_recheck_at&&Date.now()-r.last_recheck_at.getTime()<60000)||(count?.count??0)>=5)throw new DomainError(429,'rate_limited','Recheck limit reached. Try again later.',{retryAfter:60});
  await tx.query('INSERT INTO recovery_rechecks(recovery_id,requested_by) VALUES($1,$2)',[id,userId]);
  await tx.query('UPDATE recoveries SET last_recheck_at=now(),next_check_at=now(),updated_at=now(),version=version+1 WHERE id=$1',[id]);
  await enqueue(tx,s,'recovery',id,{recoveryId:id});
  await addTimeline(tx,s,r.run_id,r.source_attempt,'relayops','recovery.recheck','recheck:'+id+':'+randomUUID(),'Operator requested read-only reconciliation',new Date(),{recoveryId:id});
  await emitChange(tx,s,'recovery.changed',r.run_id,id);
  return getRecovery(tx,s,id);
}
