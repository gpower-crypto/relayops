import type {Scope} from '../../contracts/src/index.ts';
import type {Tx} from '../../db/src/db.ts';
import {scopeParams} from '../../db/src/scoped-queries.ts';
import type {WorkKind,Lease} from './types.ts';
import {one} from '../../db/src/db.ts';
export async function enqueue(tx:Tx,s:Scope,kind:WorkKind,key:string,payload:Record<string,unknown>={},nextAt=new Date()){
  await tx.query(`INSERT INTO work_items(kind,installation_id,repo_id,subject_key,payload,next_at) VALUES($1,$2,$3,$4,$5,$6)
 ON CONFLICT(kind,installation_id,repo_id,subject_key) WHERE state IN ('pending','leased') DO NOTHING`,[kind,...scopeParams(s),key,JSON.stringify(payload),nextAt]);
}
export async function assertLease(tx:Tx,lease:Lease) {
  const row=await one<{id:string}>(tx,`SELECT id FROM work_items WHERE id=$1 AND installation_id=$2 AND repo_id=$3 AND state='leased' AND lease_fence=$4 AND lease_until>now() FOR UPDATE`,[lease.id,...scopeParams(lease),lease.fence]);
  if(!row)throw new Error('lease_lost');
}
