import {createHash} from 'node:crypto';
import type {RequestHandler} from 'express';
import {z} from 'zod';
import {verifyWebhook,parseProviderJson} from '../../../packages/contracts/src/primitives.ts';
import {decodeWorkflowWebhook} from '../../../packages/github/src/normalize.ts';
import {one,transaction,type Database} from '../../../packages/db/src/db.ts';
import {getRepo,scopeFresh,scopeParams} from '../../../packages/db/src/scoped-queries.ts';
import {enqueue} from '../../../packages/domain/src/work.ts';
import {DomainError} from '../../../packages/domain/src/errors.ts';
import {logEvent,type Config} from '../../../packages/domain/src/runtime.ts';
const Guid=z.string().uuid();
const eventName=z.string().regex(/^[a-z_]{1,100}$/);
const actions=new Set(['completed','requested','in_progress']);
export function webhookHandler(db:Database,config:Config):RequestHandler{
  return async(req,res)=>{
    const raw:unknown=req.body;
    if(!Buffer.isBuffer(raw)||!verifyWebhook(raw,config.webhookSecret,req.get('x-hub-signature-256')))throw new DomainError(401,'invalid_signature','Webhook signature invalid.');
    const guid=Guid.safeParse(req.get('x-github-delivery')),event=eventName.safeParse(req.get('x-github-event'));
    if(!guid.success||!event.success)throw new DomainError(400,'invalid_delivery','Delivery identity or event is invalid.');
    const bodyHash=createHash('sha256').update(raw).digest('hex');
    let payload:ReturnType<typeof decodeWorkflowWebhook>|null=null,malformed=false,action:string|null=null;
    try{
      const parsed=parseProviderJson(raw.toString('utf8'));
      if(event.data==='workflow_run'){payload=decodeWorkflowWebhook(raw);action=payload.action;}
      else if(typeof parsed==='object'&&parsed!==null&&'action' in parsed&&typeof parsed.action==='string')action=parsed.action.slice(0,100);
    }catch{malformed=true;}
    const outcome=await transaction(db,async tx=>{
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[config.appId+':'+guid.data]);
      const existing=await one<{body_hash:string;state:string}>(tx,'SELECT body_hash,state FROM deliveries WHERE app_id=$1 AND delivery_guid=$2',[config.appId,guid.data]);
      if(existing)return existing.body_hash===bodyHash?{status:existing.state==='quarantined'?400:202,code:'duplicate'}:{status:409,code:'delivery_identity_conflict'};
      let scope:null|{installationId:string;repoId:string}=null;
      if(!malformed&&payload&&actions.has(payload.action)){
        const r=await getRepo(tx,payload.scope,true);if(r&&scopeFresh(r))scope=payload.scope;
      }
      if(scope){
        const pending=await one<{count:number}>(tx,"SELECT count(*)::int count FROM deliveries WHERE installation_id=$1 AND repo_id=$2 AND state='pending'",scopeParams(scope));
        if((pending?.count??0)>=10000)throw new DomainError(503,'inbox_capacity','Webhook inbox is at its processing limit.');
      }
      const state=malformed?'quarantined':scope?'pending':'ignored';
      await tx.query(`INSERT INTO deliveries(app_id,delivery_guid,body_hash,raw_body,event_type,action,installation_id,repo_id,state,error_code) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[config.appId,guid.data,bodyHash,scope?raw:null,event.data,action,scope?.installationId??null,scope?.repoId??null,state,malformed?'invalid_payload':null]);
      if(scope)await enqueue(tx,scope,'inbox',config.appId+':'+guid.data,{appId:config.appId,deliveryGuid:guid.data});
      return {status:malformed?400:202,code:state};
    });
    logEvent('webhook.receipt',{deliveryGuid:guid.data,outcome:outcome.code});
    if(outcome.status===409)throw new DomainError(409,'delivery_identity_conflict','Delivery identifier is already bound to different bytes.');
    if(outcome.status===400)throw new DomainError(400,'invalid_payload','Signed webhook payload is invalid.');
    res.status(202).json({status:'accepted'});
  };
}
