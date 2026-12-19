import type {Scope,Role} from '../../contracts/src/index.ts';
import {one,many,type Queryable,type Tx} from './db.ts';
import {notFound,forbidden,unavailable} from '../../domain/src/errors.ts';
export const scopeParams=(s:Scope)=>[s.installationId,s.repoId];
export const iso=(v:Date|string|null|undefined):string|null=>v==null?null:new Date(v).toISOString();
export const requiredIso=(v:Date|string):string=>new Date(v).toISOString();
export type RepoRow={installation_id:string;repo_id:string;full_name:string;active:boolean;installation_active:boolean;scope_checked_at:Date|null;last_sync_at:Date|null;coverage:string;scope_epoch:string};
export function scopeFresh(r:RepoRow,now=Date.now()){return !!r.scope_checked_at&&r.active&&r.installation_active&&now-r.scope_checked_at.getTime()<=120000;}
export async function getRepo(q:Queryable,s:Scope,lock=false){
  return one<RepoRow>(q,`SELECT r.*,i.active installation_active FROM repositories r JOIN installations i ON i.id=r.installation_id WHERE r.installation_id=$1 AND r.repo_id=$2 ${lock?'FOR UPDATE OF r':''}`,scopeParams(s));
}
export async function lockScope(tx:Tx,s:Scope){const r=await getRepo(tx,s,true);if(!r)throw notFound();return r;}
export async function requireScope(q:Queryable,s:Scope,userId:string,action=false,lock=false):Promise<RepoRow&{role:Role}> {
  const r=await one<RepoRow&{role:Role}>(q,`SELECT r.*,i.active installation_active,g.role FROM repositories r JOIN installations i ON i.id=r.installation_id JOIN repo_grants g USING(installation_id,repo_id) JOIN users u ON u.id=g.user_id WHERE r.installation_id=$1 AND r.repo_id=$2 AND g.user_id=$3 AND g.active AND u.active AND r.active AND i.active ${lock?'FOR UPDATE OF r':''}`,[...scopeParams(s),userId]);
  if(!r)throw notFound();if(action&&r.role!=='operator')throw forbidden();if(!scopeFresh(r))throw unavailable('scope_unverified','Repository authorization has not been recently confirmed.');return r;
}
export async function workspaceRows(q:Queryable,userId:string){
  return many<RepoRow&{role:Role;installation_name:string}>(q,`SELECT r.*,i.name installation_name,i.active installation_active,g.role FROM repo_grants g JOIN repositories r USING(installation_id,repo_id) JOIN installations i ON i.id=r.installation_id JOIN users u ON u.id=g.user_id WHERE g.user_id=$1 AND g.active AND u.active AND r.active AND i.active ORDER BY i.name,r.full_name`,[userId]);
}
export async function requireRun(q:Queryable,s:Scope,runId:string,lock=false) {
  const row=await one<{run_id:string;latest_attempt:number;version:string;workflow_id:string;created_at:Date;observed_at:Date;conflict:boolean}>(q,`SELECT run_id,latest_attempt,version,workflow_id,created_at,observed_at,conflict FROM runs WHERE installation_id=$1 AND repo_id=$2 AND run_id=$3 ${lock?'FOR UPDATE':''}`,[...scopeParams(s),runId]);
  if(!row)throw notFound();return row;
}
export async function requireJob(q:Queryable,s:Scope,runId:string,attempt:number,jobId:string){
  const row=await one<{job_id:string;status:string}>(q,'SELECT job_id,status FROM jobs WHERE installation_id=$1 AND repo_id=$2 AND run_id=$3 AND attempt_no=$4 AND job_id=$5',[...scopeParams(s),runId,attempt,jobId]);
  if(!row)throw notFound();return row;
}
