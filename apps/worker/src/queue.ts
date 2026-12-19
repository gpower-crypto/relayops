import {one,many,transaction,type Database,type Tx} from '../../../packages/db/src/db.ts';
import type {Lease,WorkKind} from '../../../packages/domain/src/types.ts';
import {scopeParams,lockScope,scopeFresh} from '../../../packages/db/src/scoped-queries.ts';
import {enqueue} from '../../../packages/domain/src/work.ts';
import {activeRecoverySql} from '../../../packages/domain/src/projection.ts';
type Row={id:string;kind:WorkKind;installation_id:string;repo_id:string;subject_key:string;lease_fence:string;tries:number;payload:Record<string,unknown>};
const dto=(r:Row):Lease=>({id:r.id,kind:r.kind,installationId:r.installation_id,repoId:r.repo_id,subjectKey:r.subject_key,fence:r.lease_fence,tries:r.tries,payload:r.payload});
export async function claim(db:Database){
  const r=await transaction(db,tx=>one<Row>(tx,`WITH picked AS (
 SELECT id FROM work_items WHERE next_at<=now() AND (state='pending' OR (state='leased' AND lease_until<=now()))
 ORDER BY CASE kind WHEN 'recovery' THEN 0 WHEN 'scope' THEN 1 WHEN 'inbox' THEN 2 WHEN 'sync' THEN 3 WHEN 'log' THEN 4 WHEN 'hydrate' THEN 5 ELSE 6 END,next_at,created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
 UPDATE work_items w SET state='leased',lease_until=now()+interval '30 seconds',lease_fence=w.lease_fence+1,tries=w.tries+1 FROM picked WHERE w.id=picked.id RETURNING w.*`));
  return r?dto(r):null;
}
export async function renew(db:Database,l:Lease){
  const r=await db.query("UPDATE work_items SET lease_until=now()+interval '30 seconds' WHERE id=$1 AND lease_fence=$2 AND state='leased' AND lease_until>now()",[l.id,l.fence]);return r.rowCount===1;
}
export async function finish(db:Database,l:Lease){
  await db.query("UPDATE work_items SET state='done',lease_until=NULL WHERE id=$1 AND lease_fence=$2 AND state='leased' AND lease_until>now()",[l.id,l.fence]);
}
export async function retry(db:Database,l:Lease,code:string,delaySeconds:number){
  await db.query("UPDATE work_items SET state='pending',lease_until=NULL,next_at=now()+($3::int*interval '1 second'),last_error=$4 WHERE id=$1 AND lease_fence=$2 AND state='leased' AND lease_until>now()",[l.id,l.fence,Math.max(1,Math.min(3600,Math.ceil(delaySeconds))),code]);
}
export async function dead(db:Database,l:Lease,code:string){
  await db.query("UPDATE work_items SET state='dead',lease_until=NULL,last_error=$3 WHERE id=$1 AND lease_fence=$2 AND state='leased' AND lease_until>now()",[l.id,l.fence,code]);
}
export async function schedule(db:Database,retention:boolean){
  const repos=await many<{installation_id:string;repo_id:string}>(db,'SELECT installation_id,repo_id FROM repositories ORDER BY installation_id,repo_id');
  for(const row of repos){
    const s={installationId:row.installation_id,repoId:row.repo_id};
    await transaction(db,async tx=>{
      const repo=await lockScope(tx,s);
      if(repo.active&&repo.installation_active){
        if(!repo.scope_checked_at||Date.now()-repo.scope_checked_at.getTime()>=60000)await enqueue(tx,s,'scope','scope');
        if(scopeFresh(repo)&&(!repo.last_sync_at||Date.now()-repo.last_sync_at.getTime()>=60000))await enqueue(tx,s,'sync','sync');
        await scheduleRecoveries(tx,s);
      }
      if(retention)await enqueue(tx,s,'retention','retention');
    });
  }
}
async function scheduleRecoveries(tx:Tx,s:{installationId:string;repoId:string}){
  const rows=await many<{id:string}>(tx,`SELECT id FROM recoveries WHERE installation_id=$1 AND repo_id=$2 AND state IN ${activeRecoverySql} AND next_check_at<=now() ORDER BY next_check_at LIMIT 100`,scopeParams(s));
  for(const row of rows)await enqueue(tx,s,'recovery',row.id,{recoveryId:row.id});
}
