import type {Scope,FeedEvent} from '../../contracts/src/index.ts';
import {encodeCursor} from '../../contracts/src/primitives.ts';
import {one,many,type Queryable,type Tx} from '../../db/src/db.ts';
import {scopeParams} from '../../db/src/scoped-queries.ts';
export async function emitChange(tx:Tx,s:Scope,kind:FeedEvent['kind'],runId:string|null,resourceId:string,resourceVersion?:string){
  const row=await one<{last_seq:string}>(tx,'UPDATE repo_seq SET last_seq=last_seq+1 WHERE installation_id=$1 AND repo_id=$2 RETURNING last_seq',scopeParams(s));
  if(!row)throw new Error('Missing repo feed');
  await tx.query('INSERT INTO repo_feed(installation_id,repo_id,seq,kind,run_id,resource_id,resource_version) VALUES($1,$2,$3,$4,$5,$6,$7)',[...scopeParams(s),row.last_seq,kind,runId,resourceId,resourceVersion??row.last_seq]);
  return row.last_seq;
}
export async function feedHead(q:Queryable,s:Scope){
  const head=await one<{epoch:string;last_seq:string;oldest:string}>(q,`SELECT rs.epoch,rs.last_seq,COALESCE((SELECT min(seq) FROM repo_feed f WHERE f.installation_id=rs.installation_id AND f.repo_id=rs.repo_id),rs.last_seq+1)::text oldest FROM repo_seq rs WHERE installation_id=$1 AND repo_id=$2`,scopeParams(s));
  if(!head)throw new Error('Missing repo feed');return head;
}
export async function snapshotMeta(q:Queryable,s:Scope){
  const h=await feedHead(q,s);return {revision:h.last_seq,cursor:encodeCursor({...s,epoch:h.epoch,seq:h.last_seq}),asOf:new Date().toISOString()};
}
export async function feedAfter(q:Queryable,s:Scope,after:string){
  return many<{seq:string;kind:FeedEvent['kind'];run_id:string|null;resource_id:string;resource_version:string}>(q,'SELECT seq,kind,run_id,resource_id,resource_version FROM repo_feed WHERE installation_id=$1 AND repo_id=$2 AND seq>$3 ORDER BY seq LIMIT 100',[...scopeParams(s),after]);
}
