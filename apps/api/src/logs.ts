import {Router} from 'express';
import {z} from 'zod';
import rateLimit from 'express-rate-limit';
import type {LogManifest,LogState,Scope} from '../../../packages/contracts/src/index.ts';
import {one,many,transaction,type Database,type Queryable} from '../../../packages/db/src/db.ts';
import {scopeParams,requireScope,requireJob,iso} from '../../../packages/db/src/scoped-queries.ts';
import {enqueue} from '../../../packages/domain/src/work.ts';
import {emitChange} from '../../../packages/domain/src/feed.ts';
import {DomainError,conflict} from '../../../packages/domain/src/errors.ts';
import type {Config} from '../../../packages/domain/src/runtime.ts';
import {parseScope,parseRun,parseAttempt,parseJob} from './http.ts';
import {session,requireCsrf} from './auth.ts';
type ManifestRow={state:LogState;revision:string|null;line_count:number;byte_count:number;expires_at:Date|null;truncation_reason:string|null;error_code:string|null};
type LogKey=Scope&{runId:string;attempt:number;jobId:string};
const params=(k:LogKey)=>[...scopeParams(k),k.runId,k.attempt,k.jobId];
const where='installation_id=$1 AND repo_id=$2 AND run_id=$3 AND attempt_no=$4 AND job_id=$5';
async function manifest(q:Queryable,k:LogKey):Promise<LogManifest>{
  const r=await one<ManifestRow>(q,'SELECT * FROM log_manifests WHERE '+where,params(k));
  const expired=r?.expires_at&&r.expires_at.getTime()<=Date.now()&&['ready','truncated'].includes(r.state);
  return {jobId:k.jobId,attemptNo:k.attempt,state:expired?'expired':r?.state??'pending',revision:expired?null:r?.revision??null,lineCount:expired?0:r?.line_count??0,byteCount:expired?0:r?.byte_count??0,expiresAt:iso(r?.expires_at),truncationReason:r?.truncation_reason??null,errorCode:r?.error_code??null};
}
function readable(m:LogManifest,revision:string){
  if(m.state==='expired')throw new DomainError(410,'log_expired','The retained log has expired.');
  if(!['ready','truncated'].includes(m.state))throw conflict('log_unavailable','The log is not available yet.');
  if(m.revision!==revision)throw conflict('log_revision_changed','The log changed. Reload its manifest.');
}
const route='/runs/:runId/attempts/:n/jobs/:jobId/log';
const keyFor=(req:Parameters<typeof parseScope>[0]):LogKey=>({...parseScope(req),runId:parseRun(req),attempt:parseAttempt(req),jobId:parseJob(req)});
const Revision=z.string().regex(/^[a-f0-9]{64}$/);
export function logsRouter(db:Database,config:Config){
  const router=Router({mergeParams:true});
  const limiter=rateLimit({windowMs:60000,limit:40,keyGenerator:(_req,res)=>session(res).user_id,standardHeaders:'draft-7',legacyHeaders:false,handler:(_req,_res,next)=>next(new DomainError(429,'rate_limited','Too many log requests.',{retryAfter:60}))});
  router.get(route,async(req,res)=>{const k=keyFor(req);const result=await transaction(db,async tx=>{await requireScope(tx,k,session(res).user_id);await requireJob(tx,k,k.runId,k.attempt,k.jobId);return manifest(tx,k);},'REPEATABLE READ');res.json(result);});
  router.post(route+'/acquire',limiter,requireCsrf(config),async(req,res)=>{
    z.object({}).strict().parse(req.body);const k=keyFor(req);const result=await transaction(db,async tx=>{
      await requireScope(tx,k,session(res).user_id,false,true);const j=await requireJob(tx,k,k.runId,k.attempt,k.jobId);
      if(j.status!=='completed')throw conflict('job_not_completed','Logs are acquired after a job completes.');
      const m=await manifest(tx,k);if(['ready','truncated','expired','unavailable'].includes(m.state))return m;
      await tx.query(`INSERT INTO log_manifests(installation_id,repo_id,run_id,attempt_no,job_id,state) VALUES($1,$2,$3,$4,$5,'pending') ON CONFLICT(installation_id,repo_id,run_id,attempt_no,job_id) DO UPDATE SET state='pending',error_code=NULL`,params(k));
      await enqueue(tx,k,'log',k.jobId,{runId:k.runId,attemptNo:k.attempt,jobId:k.jobId});await emitChange(tx,k,'log.changed',k.runId,k.jobId);return manifest(tx,k);
    });res.status(202).json(result);
  });
  router.get(route+'/lines',async(req,res)=>{
    const k=keyFor(req),f=z.object({revision:Revision,start:z.coerce.number().int().min(1).max(100000).default(1),count:z.coerce.number().int().min(1).max(500).default(200)}).strict().parse(req.query);
    const result=await transaction(db,async tx=>{
      await requireScope(tx,k,session(res).user_id);await requireJob(tx,k,k.runId,k.attempt,k.jobId);
      const m=await manifest(tx,k);readable(m,f.revision);
      if(f.start>Math.max(1,m.lineCount))throw new DomainError(416,'invalid_line_range','Requested line is outside the retained log.');
      const lines=await many<{line_no:number;text:string}>(tx,'SELECT line_no,text FROM log_lines WHERE '+where+' AND revision=$6 AND line_no>=$7 AND line_no<$8 ORDER BY line_no',[...params(k),f.revision,f.start,f.start+f.count]);
      return {revision:f.revision,start:f.start,lines:lines.map(l=>({number:l.line_no,text:l.text})),totalLines:m.lineCount,truncated:m.state==='truncated'};
    },'REPEATABLE READ');res.json(result);
  });
  router.get(route+'/search',limiter,async(req,res)=>{
    const k=keyFor(req),f=z.object({revision:Revision,q:z.string().trim().min(1).max(128),afterLine:z.coerce.number().int().min(0).max(100000).optional(),beforeLine:z.coerce.number().int().min(1).max(100001).optional(),limit:z.coerce.number().int().min(1).max(200).default(100)}).strict().refine(v=>v.afterLine===undefined||v.beforeLine===undefined,'Use only one search cursor').parse(req.query);
    const result=await transaction(db,async tx=>{
      await requireScope(tx,k,session(res).user_id);await requireJob(tx,k,k.runId,k.attempt,k.jobId);
      const m=await manifest(tx,k);readable(m,f.revision);
      const base=' FROM log_lines WHERE '+where+' AND revision=$6 AND strpos(lower(text),lower($7))>0';
      const values=[...params(k),f.revision,f.q];
      const count=await one<{count:number}>(tx,'SELECT count(*)::int count FROM (SELECT 1'+base+' LIMIT 1001) matches',values);
      const backward=f.beforeLine!==undefined,bound=f.beforeLine??f.afterLine??0;
      const rows=await many<{line_no:number}>(tx,'SELECT line_no'+base+' AND line_no '+(backward?'<':'>')+' $8 ORDER BY line_no '+(backward?'DESC':'ASC')+' LIMIT $9',[...values,bound,f.limit]);
      const lines=rows.map(r=>r.line_no);if(backward)lines.reverse();
      const first=lines[0],last=lines.at(-1);
      const prev=first===undefined?null:await one<{line_no:number}>(tx,'SELECT line_no'+base+' AND line_no<$8 ORDER BY line_no DESC LIMIT 1',[...values,first]);
      const next=last===undefined?null:await one<{line_no:number}>(tx,'SELECT line_no'+base+' AND line_no>$8 ORDER BY line_no LIMIT 1',[...values,last]);
      return {revision:f.revision,matchCount:Math.min(count?.count??0,1000),countCapped:(count?.count??0)>=1000,lines,nextAfterLine:next?last!:null,prevBeforeLine:prev?first:null};
    },'REPEATABLE READ');res.json(result);
  });
  return router;
}
