import {Router} from 'express';
import {z} from 'zod';
import {RecoveryInput} from '../../../packages/contracts/src/index.ts';
import {transaction,type Database} from '../../../packages/db/src/db.ts';
import {requireScope} from '../../../packages/db/src/scoped-queries.ts';
import {admitRecovery,getRecovery,requestRecheck} from '../../../packages/domain/src/recoveries.ts';
import type {Config} from '../../../packages/domain/src/runtime.ts';
import {parseScope,parseRun,Uuid} from './http.ts';
import {session,requireCsrf} from './auth.ts';
export function recoveriesRouter(db:Database,config:Config){
  const router=Router({mergeParams:true});
  router.post('/runs/:runId/recoveries',requireCsrf(config),async(req,res)=>{
    const s=parseScope(req),runId=parseRun(req),key=Uuid.parse(req.get('idempotency-key')),input=RecoveryInput.parse(req.body),user=session(res).user_id;
    const result=await transaction(db,tx=>admitRecovery(tx,s,runId,user,key,input,config.writesEnabled));res.status(202).json(result);
  });
  router.get('/recoveries/:id',async(req,res)=>{
    const s=parseScope(req),id=Uuid.parse(req.params.id),user=session(res).user_id;
    const result=await transaction(db,async tx=>{await requireScope(tx,s,user);return getRecovery(tx,s,id);},'REPEATABLE READ');res.json(result);
  });
  router.post('/recoveries/:id/recheck',requireCsrf(config),async(req,res)=>{
    z.object({}).strict().parse(req.body);const s=parseScope(req),id=Uuid.parse(req.params.id),user=session(res).user_id;
    const result=await transaction(db,tx=>requestRecheck(tx,s,id,user));res.status(202).json(result);
  });
  return router;
}
