import {z} from 'zod';
import {Router} from 'express';
import type {Scope,RunSummary,Attempt,Status,Conclusion,Job,LogState} from '../../../packages/contracts/src/index.ts';
import {Id,Timestamp,RecoveryState} from '../../../packages/contracts/src/index.ts';
import {one,many,transaction,type Database,type Queryable} from '../../../packages/db/src/db.ts';
import {scopeParams,requireScope,requireRun,requiredIso,iso,type RepoRow} from '../../../packages/db/src/scoped-queries.ts';
import {snapshotMeta} from '../../../packages/domain/src/feed.ts';
import {getActiveRecovery,listRecoveries,readEligibility} from '../../../packages/domain/src/recoveries.ts';
import {notFound} from '../../../packages/domain/src/errors.ts';
import type {Config} from '../../../packages/domain/src/runtime.ts';
import {session} from './auth.ts';
import {parseScope,parseRun,parseAttempt,Limit,pageCursor,readPageCursor,Uuid} from './http.ts';
type RunRow={run_id:string;workflow_id:string;workflow_name:string;run_number:string;head_sha:string;branch:string|null;actor:string|null;trigger:string;created_at:Date;latest_attempt:number;version:string;observed_at:Date;conflict:boolean;status:Status;conclusion:Conclusion;provider_updated_at:Date|null;started_at:Date|null;completed_at:Date|null};
const runSelect=`SELECT r.*,a.status,a.conclusion,a.provider_updated_at,a.started_at,a.completed_at FROM runs r JOIN attempts a ON a.installation_id=r.installation_id AND a.repo_id=r.repo_id AND a.run_id=r.run_id AND a.attempt_no=r.latest_attempt`;
export function runDto(r:RunRow,repo:RepoRow):RunSummary {
  const duration=r.started_at&&r.completed_at?Math.max(0,r.completed_at.getTime()-r.started_at.getTime()):null;
  const slug=repo.full_name.split('/').map(encodeURIComponent).join('/');
  return {runId:r.run_id,workflowId:r.workflow_id,workflowName:r.workflow_name,runNumber:Number(r.run_number),headSha:r.head_sha,branch:r.branch,actor:r.actor,trigger:r.trigger,createdAt:requiredIso(r.created_at),latestAttempt:r.latest_attempt,status:r.status,conclusion:r.conclusion,durationMs:duration,providerUpdatedAt:iso(r.provider_updated_at),observedAt:requiredIso(r.observed_at),version:r.version,freshness:r.conflict?'conflict':r.status==='unknown'?'unknown':Date.now()-r.observed_at.getTime()>120000?'stale':'fresh',sourceUrl:'https://github.com/'+slug+'/actions/runs/'+r.run_id};
}
type AttemptRow={attempt_no:number;status:Status;conclusion:Conclusion;provider_updated_at:Date|null;observed_at:Date;started_at:Date|null;completed_at:Date|null;source:Attempt['source'];coverage:string};
function attemptDto(a:AttemptRow):Attempt{return {attemptNo:a.attempt_no,status:a.status,conclusion:a.conclusion,providerUpdatedAt:iso(a.provider_updated_at),observedAt:requiredIso(a.observed_at),startedAt:iso(a.started_at),completedAt:iso(a.completed_at),source:a.source,coverage:a.coverage};}
const Filters=z.object({status:z.enum(['all','failure','success','active','cancelled','timed_out','unknown']).default('failure'),workflowId:Id.optional(),branch:z.string().max(255).optional(),q:z.string().trim().max(120).optional(),from:Timestamp.optional(),to:Timestamp.optional(),limit:Limit,cursor:z.string().max(2048).optional()}).strict();
const RunPage=z.object({createdAt:Timestamp,id:Id});
const TimelinePage=z.object({eventAt:Timestamp,id:Uuid});
type JobRow={job_id:string;attempt_no:number;name:string;status:Status;conclusion:Conclusion;started_at:Date|null;completed_at:Date|null;steps:Job['steps'];log_state:LogState};
async function requireAttempt(q:Queryable,s:Scope,runId:string,n:number){
  const a=await one<AttemptRow>(q,'SELECT * FROM attempts WHERE installation_id=$1 AND repo_id=$2 AND run_id=$3 AND attempt_no=$4',[...scopeParams(s),runId,n]);if(!a)throw notFound();return a;
}
export function runsRouter(db:Database,config:Config){
  const router=Router({mergeParams:true});
  router.get('/runs',async(req,res)=>{
    const s=parseScope(req),f=Filters.parse(req.query),user=session(res).user_id;
    const result=await transaction(db,async tx=>{
      const repo=await requireScope(tx,s,user);
      const {cursor,...filters}=f;const binding=JSON.stringify([s,filters]);
      const before=readPageCursor(config.sessionSecret,binding,cursor,RunPage);
      const params:unknown[]=[...scopeParams(s),f.from??new Date(Date.now()-7*86400000).toISOString(),f.to??new Date().toISOString()];
      let sql=runSelect+' WHERE r.installation_id=$1 AND r.repo_id=$2 AND r.created_at>=$3 AND r.created_at<=$4';
      const add=(value:unknown,clause:(placeholder:string)=>string)=>{params.push(value);sql+=clause('$'+params.length);};
      if(f.status==='active')sql+=" AND a.status NOT IN ('completed','unknown')";
      else if(f.status==='unknown')sql+=" AND (a.status='unknown' OR r.conflict)";
      else if(f.status!=='all')add(f.status,p=>' AND a.conclusion='+p);
      if(f.workflowId)add(f.workflowId,p=>' AND r.workflow_id='+p);
      if(f.branch)add(f.branch,p=>' AND r.branch='+p);
      if(f.q)add(f.q,p=>" AND strpos(lower(concat_ws(' ',r.workflow_name,r.run_number::text,r.head_sha,r.branch)),lower("+p+"))>0");
      if(before){params.push(before.createdAt,before.id);sql+=' AND (r.created_at,r.run_id)<($'+(params.length-1)+'::timestamptz,$'+params.length+'::bigint)';}
      params.push(f.limit+1);const rows=await many<RunRow>(tx,sql+' ORDER BY r.created_at DESC,r.run_id DESC LIMIT $'+params.length,params);
      const page=rows.slice(0,f.limit),last=page.at(-1);
      return {items:page.map(r=>runDto(r,repo)),nextCursor:rows.length>f.limit&&last?pageCursor(config.sessionSecret,binding,{createdAt:requiredIso(last.created_at),id:last.run_id}):null,coverage:repo.coverage,...await snapshotMeta(tx,s)};
    },'REPEATABLE READ');res.json(result);
  });
  router.get('/runs/:runId',async(req,res)=>{
    const s=parseScope(req),id=parseRun(req),user=session(res).user_id;
    const result=await transaction(db,async tx=>{
      const repo=await requireScope(tx,s,user);
      const r=await one<RunRow>(tx,runSelect+' WHERE r.installation_id=$1 AND r.repo_id=$2 AND r.run_id=$3',[...scopeParams(s),id]);
      if(!r)throw notFound();
      const attempts=await many<AttemptRow>(tx,'SELECT * FROM attempts WHERE installation_id=$1 AND repo_id=$2 AND run_id=$3 ORDER BY attempt_no DESC',[...scopeParams(s),id]);
      const activeRecovery=await getActiveRecovery(tx,s,id);
      const latestRecovery=(await listRecoveries(tx,s,{runId:id,limit:1}))[0]??null;
      return {run:runDto(r,repo),attempts:attempts.map(attemptDto),activeRecovery,latestRecovery,eligibility:await readEligibility(tx,s,id,repo,config.writesEnabled),...await snapshotMeta(tx,s)};
    },'REPEATABLE READ');res.json(result);
  });
  router.get('/runs/:runId/attempts/:n/jobs',async(req,res)=>{
    const s=parseScope(req),id=parseRun(req),n=parseAttempt(req),user=session(res).user_id;
    const result=await transaction(db,async tx=>{
      await requireScope(tx,s,user);const a=await requireAttempt(tx,s,id,n);
      const rows=await many<JobRow>(tx,`SELECT j.*,CASE WHEN l.expires_at<=now() AND l.state IN ('ready','truncated') THEN 'expired' ELSE COALESCE(l.state,'pending') END log_state FROM jobs j LEFT JOIN log_manifests l USING(installation_id,repo_id,run_id,attempt_no,job_id) WHERE j.installation_id=$1 AND j.repo_id=$2 AND j.run_id=$3 AND j.attempt_no=$4 ORDER BY (j.conclusion='failure') DESC NULLS LAST,j.job_id LIMIT 200`,[...scopeParams(s),id,n]);
      return {items:rows.map(r=>({jobId:r.job_id,attemptNo:r.attempt_no,name:r.name,status:r.status,conclusion:r.conclusion,startedAt:iso(r.started_at),completedAt:iso(r.completed_at),steps:r.steps,logState:r.log_state} satisfies Job)),coverage:a.coverage,...await snapshotMeta(tx,s)};
    },'REPEATABLE READ');res.json(result);
  });
  router.get('/runs/:runId/timeline',async(req,res)=>{
    const s=parseScope(req),id=parseRun(req),user=session(res).user_id;
    const f=z.object({limit:Limit,before:z.string().max(2048).optional(),attempt:z.coerce.number().int().positive().optional()}).strict().parse(req.query);
    const binding=JSON.stringify([s,id,'timeline',f.attempt??null]);const before=readPageCursor(config.sessionSecret,binding,f.before,TimelinePage);
    const result=await transaction(db,async tx=>{
      await requireScope(tx,s,user);await requireRun(tx,s,id);
      const params:unknown[]=[...scopeParams(s),id];let sql='SELECT id,attempt_no,kind,source,event_at,recorded_at,label,details FROM timeline WHERE installation_id=$1 AND repo_id=$2 AND run_id=$3';
      if(f.attempt){params.push(f.attempt);sql+=' AND attempt_no=$'+params.length;}
      if(before){params.push(before.eventAt,before.id);sql+=' AND (event_at,id)<($'+(params.length-1)+'::timestamptz,$'+params.length+'::uuid)';}
      params.push(f.limit+1);
      const rows=await many<{id:string;attempt_no:number|null;kind:string;source:'github'|'relayops';event_at:Date;recorded_at:Date;label:string;details:Record<string,unknown>}>(tx,sql+' ORDER BY event_at DESC,id DESC LIMIT $'+params.length,params);
      const page=rows.slice(0,f.limit),last=page.at(-1);
      return {items:page.map(r=>({id:r.id,attemptNo:r.attempt_no,kind:r.kind,source:r.source,eventAt:requiredIso(r.event_at),recordedAt:requiredIso(r.recorded_at),label:r.label,details:r.details})),nextCursor:rows.length>f.limit&&last?pageCursor(config.sessionSecret,binding,{eventAt:requiredIso(last.event_at),id:last.id}):null,...await snapshotMeta(tx,s)};
    },'REPEATABLE READ');res.json(result);
  });
  router.get('/recoveries',async(req,res)=>{
    const s=parseScope(req),user=session(res).user_id;
    const f=z.object({runId:Id.optional(),state:RecoveryState.optional(),limit:Limit,cursor:z.string().max(2048).optional()}).strict().parse(req.query);
    const binding=JSON.stringify([s,'recoveries',f.runId??null,f.state??null]);const before=readPageCursor(config.sessionSecret,binding,f.cursor,z.object({createdAt:Timestamp,id:Uuid}));
    const result=await transaction(db,async tx=>{await requireScope(tx,s,user);if(f.runId)await requireRun(tx,s,f.runId);const rows=await listRecoveries(tx,s,{...f,limit:f.limit+1,before});const page=rows.slice(0,f.limit),last=page.at(-1);return {items:page,nextCursor:rows.length>f.limit&&last?pageCursor(config.sessionSecret,binding,{createdAt:last.createdAt,id:last.id}):null,...await snapshotMeta(tx,s)};},'REPEATABLE READ');res.json(result);
  });
  return router;
}
