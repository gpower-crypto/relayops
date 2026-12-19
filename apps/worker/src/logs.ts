import {Id,AttemptNumber} from '../../../packages/contracts/src/index.ts';
import type {Lease} from '../../../packages/domain/src/types.ts';
import {one,many,transaction,type Database,type Tx} from '../../../packages/db/src/db.ts';
import {getRepo,lockScope,scopeFresh,scopeParams,requireJob} from '../../../packages/db/src/scoped-queries.ts';
import {assertLease} from '../../../packages/domain/src/work.ts';
import {emitChange} from '../../../packages/domain/src/feed.ts';
import {GitHubAdapter,ProviderError} from '../../../packages/github/src/adapter.ts';
import {sanitizeLog} from '../../../packages/github/src/log-content.ts';
const LIMIT_REPO=100*1024*1024,LIMIT_GLOBAL=512*1024*1024;
const where='installation_id=$1 AND repo_id=$2 AND run_id=$3 AND attempt_no=$4 AND job_id=$5';
const identity=(l:Lease)=>({runId:Id.parse(l.payload.runId),n:AttemptNumber.parse(l.payload.attemptNo),jobId:Id.parse(l.payload.jobId)});
async function expire(tx:Tx,l:Lease,k:{runId:string;n:number;jobId:string},reason:string){
  const values=[...scopeParams(l),k.runId,k.n,k.jobId];
  await tx.query('DELETE FROM log_lines WHERE '+where,values);
  await tx.query("UPDATE log_manifests SET state='expired',revision=NULL,line_count=0,byte_count=0,truncation_reason=$6 WHERE "+where,[...values,reason]);
  await emitChange(tx,l,'log.changed',k.runId,k.jobId);
}
export async function setLogError(db:Database,l:Lease,code:string,state:'error'|'unavailable'){
  const k=identity(l);
  await transaction(db,async tx=>{await lockScope(tx,l);await assertLease(tx,l);
    await tx.query(`INSERT INTO log_manifests(installation_id,repo_id,run_id,attempt_no,job_id,state,error_code) VALUES($1,$2,$3,$4,$5,$6,$7)
 ON CONFLICT(installation_id,repo_id,run_id,attempt_no,job_id) DO UPDATE SET state=EXCLUDED.state,error_code=EXCLUDED.error_code WHERE log_manifests.state NOT IN ('ready','truncated','expired')`,[...scopeParams(l),k.runId,k.n,k.jobId,state,code]);
    await emitChange(tx,l,'log.changed',k.runId,k.jobId);
  });
}
export async function processLog(db:Database,adapter:GitHubAdapter,l:Lease){
  const k=identity(l);const repo=await getRepo(db,l);if(!repo||!scopeFresh(repo))throw new Error('scope_unverified');
  const job=await requireJob(db,l,k.runId,k.n,k.jobId);if(job.status!=='completed')return;
  const current=await one<{state:string}>(db,'SELECT state FROM log_manifests WHERE '+where,[...scopeParams(l),k.runId,k.n,k.jobId]);
  if(current&&['ready','truncated','expired','unavailable'].includes(current.state))return;
  let downloaded;
  try{downloaded=await adapter.downloadJobLog(l,repo.full_name,k.jobId);}
  catch(e){if(e instanceof ProviderError&&e.code==='provider_not_found'){await setLogError(db,l,'provider_log_unavailable','unavailable');return;}throw e;}
  const parsed=sanitizeLog(downloaded.bytes,downloaded.truncated);
  await transaction(db,async tx=>{
    // Global capacity lock precedes per-repo lock; no network while holding either.
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('relayops-log-capacity',0))");
    const r=await lockScope(tx,l);await assertLease(tx,l);if(!scopeFresh(r))return;
    await requireJob(tx,l,k.runId,k.n,k.jobId);
    const values=[...scopeParams(l),k.runId,k.n,k.jobId];
    const existing=await one<{state:string;revision:string|null}>(tx,'SELECT state,revision FROM log_manifests WHERE '+where,values);
    if(existing&&['ready','truncated','expired','unavailable'].includes(existing.state))return;
    const old=await many<{run_id:string;attempt_no:number;job_id:string;byte_count:number}>(tx,"SELECT run_id,attempt_no,job_id,byte_count FROM log_manifests WHERE installation_id=$1 AND repo_id=$2 AND state IN ('ready','truncated') ORDER BY expires_at,stored_at",scopeParams(l));
    let used=old.reduce((sum,x)=>sum+x.byte_count,0);
    for(const entry of old){if(used+parsed.byteCount<=LIMIT_REPO)break;await expire(tx,l,{runId:entry.run_id,n:entry.attempt_no,jobId:entry.job_id},'repository_storage_cap');used-=entry.byte_count;}
    const global=await one<{total:string}>(tx,"SELECT COALESCE(sum(byte_count),0)::text total FROM log_manifests WHERE state IN ('ready','truncated')");
    if(Number(global?.total??0)+parsed.byteCount>LIMIT_GLOBAL)throw new Error('log_global_storage_cap');
    await tx.query('DELETE FROM log_lines WHERE '+where,values);
    await tx.query(`INSERT INTO log_manifests(installation_id,repo_id,run_id,attempt_no,job_id,revision,state,line_count,byte_count,stored_at,expires_at,truncation_reason,error_code) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,now(),now()+interval '7 days',$10,NULL)
 ON CONFLICT(installation_id,repo_id,run_id,attempt_no,job_id) DO UPDATE SET revision=EXCLUDED.revision,state=EXCLUDED.state,line_count=EXCLUDED.line_count,byte_count=EXCLUDED.byte_count,stored_at=EXCLUDED.stored_at,expires_at=EXCLUDED.expires_at,truncation_reason=EXCLUDED.truncation_reason,error_code=NULL`,[...values,parsed.revision,parsed.state,parsed.lines.length,parsed.byteCount,parsed.truncationReason]);
    for(let start=0;start<parsed.lines.length;start+=2000){const lines=parsed.lines.slice(start,start+2000);const indices=lines.map((_,i)=>start+i+1);
      await tx.query(`INSERT INTO log_lines(installation_id,repo_id,run_id,attempt_no,job_id,revision,line_no,text)
 SELECT $1::bigint,$2::bigint,$3::bigint,$4::int,$5::bigint,$6::text,u.line_no,u.text FROM unnest($7::int[],$8::text[]) AS u(line_no,text)`,[...values,parsed.revision,indices,lines]);
    }
    await emitChange(tx,l,'log.changed',k.runId,k.jobId);
  });
}
export async function processRetention(db:Database,l:Lease){
  await transaction(db,async tx=>{
    const repo=await lockScope(tx,l);await assertLease(tx,l);
    const rows=await many<{run_id:string;attempt_no:number;job_id:string}>(tx,"SELECT run_id,attempt_no,job_id FROM log_manifests WHERE installation_id=$1 AND repo_id=$2 AND state IN ('ready','truncated') AND (expires_at<=now() OR NOT $3)",[...scopeParams(l),repo.active&&repo.installation_active]);
    for(const row of rows)await expire(tx,l,{runId:row.run_id,n:row.attempt_no,jobId:row.job_id},repo.active?'retention_expired':'scope_revoked');
    await tx.query("UPDATE deliveries SET state=CASE WHEN state='pending' THEN 'dead' ELSE state END,raw_body=NULL,error_code=CASE WHEN state='pending' THEN 'retention_expired' ELSE error_code END WHERE installation_id=$1 AND repo_id=$2 AND (received_at<now()-interval '72 hours' OR NOT $3)",[...scopeParams(l),repo.active&&repo.installation_active]);
    await tx.query("DELETE FROM deliveries WHERE received_at<now()-interval '90 days' AND state<>'pending' AND (installation_id=$1 AND repo_id=$2 OR installation_id IS NULL)",scopeParams(l));
    await tx.query("UPDATE recoveries SET reason=NULL WHERE installation_id=$1 AND repo_id=$2 AND created_at<now()-interval '30 days'",scopeParams(l));
    await tx.query("DELETE FROM recovery_rechecks WHERE requested_at<now()-interval '90 days'");
    // Preserve dispatch guards and all active/uncertain intents. Retain terminal run rows while a recovery FK exists.
    await tx.query(`DELETE FROM recoveries r WHERE r.installation_id=$1 AND r.repo_id=$2 AND r.state IN ('resolved_success','resolved_failure','rejected_no_send') AND r.created_at<now()-interval '90 days' AND NOT EXISTS(SELECT 1 FROM recovery_rechecks y WHERE y.recovery_id=r.id) AND EXISTS(SELECT 1 FROM runs x WHERE x.installation_id=r.installation_id AND x.repo_id=r.repo_id AND x.run_id=r.run_id AND x.created_at<now()-interval '30 days')`,scopeParams(l));
    await tx.query(`DELETE FROM runs r WHERE r.installation_id=$1 AND r.repo_id=$2 AND r.observed_at<now()-interval '30 days' AND NOT EXISTS(SELECT 1 FROM recoveries x WHERE x.installation_id=r.installation_id AND x.repo_id=r.repo_id AND x.run_id=r.run_id)`,scopeParams(l));
    await tx.query(`DELETE FROM repo_feed f WHERE f.installation_id=$1 AND f.repo_id=$2 AND f.seq<=GREATEST(COALESCE((SELECT max(seq) FROM repo_feed WHERE installation_id=$1 AND repo_id=$2 AND created_at<now()-interval '24 hours'),0),COALESCE((SELECT last_seq-10000 FROM repo_seq WHERE installation_id=$1 AND repo_id=$2),0))`,scopeParams(l));
    await tx.query("DELETE FROM sessions WHERE expires_at<=now() OR idle_at<=now()");
    await tx.query("DELETE FROM work_items WHERE installation_id=$1 AND repo_id=$2 AND state IN ('done','dead') AND created_at<now()-interval '30 days'",scopeParams(l));
  });
}
