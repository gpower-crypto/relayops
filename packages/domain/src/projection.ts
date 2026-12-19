import {createHash} from 'node:crypto';
import type {Observation} from './types.ts';
import type {Scope} from '../../contracts/src/index.ts';
import {one,type Tx} from '../../db/src/db.ts';
import {lockScope,scopeParams,iso} from '../../db/src/scoped-queries.ts';
import {classifyObservation,observedRecovery} from './policy.ts';
import {emitChange} from './feed.ts';
import {enqueue} from './work.ts';
import {addTimeline} from './timeline.ts';
export const activeRecoverySql="('queued','preflight','dispatching','acknowledged','uncertain','observing','blocked_unknown')";
type CurrentAttempt={status:string;conclusion:string|null;provider_updated_at:Date|null;source:string};
type CurrentRun={latest_attempt:number;version:string;conflict:boolean;workflow_id:string;head_sha:string};
type RecoveryRow={id:string;state:string;source_attempt:number;dispatch_started_at:Date|null;observed_attempt:number|null;version:string};
export async function reconcileObservation(tx:Tx,s:Scope,runId:string,attempt:number,status:string,conclusion:string|null,source:string){
  const r=await one<RecoveryRow>(tx,`SELECT id,state,source_attempt,dispatch_started_at,observed_attempt,version FROM recoveries WHERE installation_id=$1 AND repo_id=$2 AND run_id=$3 AND state IN ${activeRecoverySql} FOR UPDATE`,[...scopeParams(s),runId]);
  if(!r)return;
  const next=observedRecovery({state:r.state,sourceAttempt:r.source_attempt,dispatchStartedAt:iso(r.dispatch_started_at),observedAttempt:r.observed_attempt},attempt,status,conclusion);
  if(!next||(next.state===r.state&&next.observedAttempt===r.observed_attempt))return;
  const updated=await one<{version:string}>(tx,`UPDATE recoveries SET state=$2,observed_attempt=$3,observation_source=$4,observed_deadline=COALESCE(observed_deadline,now()+interval '30 minutes'),updated_at=now(),version=version+1,next_check_at=CASE WHEN $2 IN ('resolved_success','resolved_failure') THEN NULL ELSE next_check_at END WHERE id=$1 RETURNING version`,[r.id,next.state,next.observedAttempt,source]);
  await addTimeline(tx,s,runId,attempt,'relayops','recovery.observed','recovery:'+r.id+':'+updated!.version,next.state.startsWith('resolved')?'Newer attempt reached a terminal outcome':'Newer attempt observed; attribution unknown',new Date(),{recoveryId:r.id,state:next.state,attempt,conclusion});
  await emitChange(tx,s,'recovery.changed',runId,r.id,updated!.version);
}
export async function projectObservation(tx:Tx,o:Observation){
  const repo=await lockScope(tx,o);
  if(!repo.active||!repo.installation_active||Date.parse(o.createdAt)<Date.now()-30*86400000)return 'ignored';
  const key=[...scopeParams(o),o.runId];
  const run=await one<CurrentRun>(tx,'SELECT latest_attempt,version,conflict,workflow_id,head_sha FROM runs WHERE installation_id=$1 AND repo_id=$2 AND run_id=$3 FOR UPDATE',key);
  if(run&&(run.workflow_id!==o.workflowId||run.head_sha!==o.headSha)){
    await tx.query('UPDATE runs SET conflict=true,version=version+1 WHERE installation_id=$1 AND repo_id=$2 AND run_id=$3',key);
    await emitChange(tx,o,'run.changed',o.runId,o.runId);
    return 'conflict';
  }
  if(!run)await tx.query(`INSERT INTO runs(installation_id,repo_id,run_id,workflow_id,workflow_name,run_number,head_sha,branch,actor,trigger,created_at,latest_attempt,observed_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,[...key,o.workflowId,o.workflowName,o.runNumber,o.headSha,o.branch,o.actor,o.trigger,o.createdAt,o.attemptNo,o.observedAt]);
  const current=await one<CurrentAttempt>(tx,'SELECT status,conclusion,provider_updated_at,source FROM attempts WHERE installation_id=$1 AND repo_id=$2 AND run_id=$3 AND attempt_no=$4 FOR UPDATE',[...key,o.attemptNo]);
  const decision=classifyObservation(current?{status:current.status,conclusion:current.conclusion,providerUpdatedAt:iso(current.provider_updated_at),source:current.source}:null,o);
  const latest=!run||o.attemptNo>=run.latest_attempt;
  if(decision==='ignore_stale')return decision;
  if(decision==='conflict'){
    if(latest){await tx.query('UPDATE runs SET conflict=true,version=version+1 WHERE installation_id=$1 AND repo_id=$2 AND run_id=$3',key);await emitChange(tx,o,'run.changed',o.runId,o.runId);}
    await enqueue(tx,o,'hydrate',o.runId+':'+o.attemptNo,{runId:o.runId,attemptNo:o.attemptNo});
    return decision;
  }
  if(decision==='duplicate'){
    // Only a direct read confirms current freshness. Replayed webhook bytes do not.
    if(o.source!=='webhook'){
      await tx.query(`UPDATE attempts SET observed_at=GREATEST(observed_at,$5),provider_updated_at=GREATEST(provider_updated_at,$6) WHERE installation_id=$1 AND repo_id=$2 AND run_id=$3 AND attempt_no=$4`,[...key,o.attemptNo,o.observedAt,o.providerUpdatedAt]);
      if(latest){
        const clear=run?.conflict&&o.source==='readback';
        await tx.query('UPDATE runs SET observed_at=GREATEST(observed_at,$4),conflict=CASE WHEN $5 THEN false ELSE conflict END,version=version+CASE WHEN $5 THEN 1 ELSE 0 END WHERE installation_id=$1 AND repo_id=$2 AND run_id=$3',[...key,o.observedAt,!!clear]);
        if(clear)await emitChange(tx,o,'run.changed',o.runId,o.runId);
      }
      await reconcileObservation(tx,o,o.runId,o.attemptNo,o.status,o.conclusion,o.source);
    }
    return decision;
  }
  await tx.query(`INSERT INTO attempts(installation_id,repo_id,run_id,attempt_no,status,conclusion,provider_updated_at,observed_at,started_at,completed_at,source) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
 ON CONFLICT(installation_id,repo_id,run_id,attempt_no) DO UPDATE SET status=EXCLUDED.status,conclusion=EXCLUDED.conclusion,provider_updated_at=EXCLUDED.provider_updated_at,observed_at=EXCLUDED.observed_at,started_at=COALESCE(EXCLUDED.started_at,attempts.started_at),completed_at=EXCLUDED.completed_at,source=EXCLUDED.source`,[...key,o.attemptNo,o.status,o.conclusion,o.providerUpdatedAt,o.observedAt,o.startedAt,o.completedAt,o.source]);
  if(run)await tx.query(`UPDATE runs SET latest_attempt=GREATEST(latest_attempt,$4),observed_at=CASE WHEN $4>=latest_attempt THEN $5 ELSE observed_at END,version=version+1,conflict=CASE WHEN $4>latest_attempt OR ($4=latest_attempt AND $6) THEN false ELSE conflict END WHERE installation_id=$1 AND repo_id=$2 AND run_id=$3`,[...key,o.attemptNo,o.observedAt,o.source==='readback']);
  const fp=createHash('sha256').update(JSON.stringify([o.attemptNo,o.status,o.conclusion,o.providerUpdatedAt])).digest('hex');
  await addTimeline(tx,o,o.runId,o.attemptNo,'github',decision==='correct'?'attempt.corrected':'attempt.observed','observation:'+fp,'Attempt '+o.attemptNo+' · '+(o.conclusion??o.status),o.providerUpdatedAt??o.observedAt,{status:o.status,conclusion:o.conclusion,source:o.source});
  await emitChange(tx,o,'attempt.changed',o.runId,String(o.attemptNo));
  if(o.status==='completed'&&o.source==='webhook')await enqueue(tx,o,'hydrate',o.runId+':'+o.attemptNo,{runId:o.runId,attemptNo:o.attemptNo});
  await reconcileObservation(tx,o,o.runId,o.attemptNo,o.status,o.conclusion,o.source);
  return decision;
}
