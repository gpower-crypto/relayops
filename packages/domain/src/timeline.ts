import type {Scope} from '../../contracts/src/index.ts';
import type {Tx} from '../../db/src/db.ts';
import {scopeParams} from '../../db/src/scoped-queries.ts';
export async function addTimeline(tx:Tx,s:Scope,runId:string,attempt:number|null,source:'github'|'relayops',kind:string,sourceKey:string,label:string,eventAt:Date|string,details:Record<string,unknown>={}){
  await tx.query(`INSERT INTO timeline(installation_id,repo_id,run_id,attempt_no,source,kind,event_at,source_key,label,details) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
 ON CONFLICT(installation_id,repo_id,run_id,source_key) DO NOTHING`,[...scopeParams(s),runId,attempt,source,kind,eventAt,sourceKey,label,JSON.stringify(details)]);
}
