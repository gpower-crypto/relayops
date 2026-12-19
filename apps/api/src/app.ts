import express,{Router,type ErrorRequestHandler,type RequestHandler} from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {ZodError} from 'zod';
import type {Database} from '../../../packages/db/src/db.ts';
import {one,transaction} from '../../../packages/db/src/db.ts';
import {workspaceRows,scopeFresh,requireScope,iso} from '../../../packages/db/src/scoped-queries.ts';
import {feedHead} from '../../../packages/domain/src/feed.ts';
import {DomainError} from '../../../packages/domain/src/errors.ts';
import {logEvent,type Config} from '../../../packages/domain/src/runtime.ts';
import {authRouter,requireSession,session} from './auth.ts';
import {parseScope} from './http.ts';
import {runsRouter} from './runs.ts';
import {logsRouter} from './logs.ts';
import {recoveriesRouter} from './recoveries.ts';
import {streamRouter} from './stream.ts';
export function createApp(db:Database,config:Config,opts:{webhook?:RequestHandler;staticDir?:string}={}){
  const app=express();app.disable('x-powered-by');
  app.use(helmet({crossOriginEmbedderPolicy:false,contentSecurityPolicy:{directives:{defaultSrc:["'self'"],scriptSrc:["'self'"],styleSrc:["'self'","'unsafe-inline'"],connectSrc:["'self'"],imgSrc:["'self'","data:"],objectSrc:["'none'"],frameAncestors:["'none'"],upgradeInsecureRequests:config.production?[]:null}}}));
  app.use((_req,res,next)=>{res.locals.requestId=randomUUID();res.set('X-Request-Id',String(res.locals.requestId));next();});
  app.get('/health/live',(_req,res)=>res.json({status:'ok'}));
  app.get('/health/ready',async(_req,res)=>{
    try{const row=await one<{ready:boolean}>(db,"SELECT to_regclass('public.recovery_rechecks') IS NOT NULL AND to_regclass('public.repo_feed') IS NOT NULL ready");res.status(row?.ready?200:503).json({status:row?.ready?'ok':'unready'});}
    catch{res.status(503).json({status:'unready'});}
  });
  app.post('/hooks/github/v1',express.raw({type:'application/json',limit:'2mb',inflate:false}),opts.webhook??((_req,_res,next)=>next(new DomainError(503,'ingress_unavailable','Webhook ingress is unavailable.'))));
  app.use('/api',(_req,res,next)=>{res.set('Cache-Control','no-store');next();});
  app.use(express.json({limit:'64kb',strict:true}),cookieParser());
  const api=Router();api.use(authRouter(db,config));api.use(requireSession(db));
  api.get('/workspaces',async(_req,res)=>{
    const rows=await workspaceRows(db,session(res).user_id);
    const groups=new Map<string,{installationId:string;name:string;repositories:{repoId:string;fullName:string;role:'viewer'|'operator';scopeCheckedAt:string|null;scopeState:'fresh'|'stale'|'unknown'}[]}>();
    for(const r of rows){let g=groups.get(r.installation_id);if(!g){g={installationId:r.installation_id,name:r.installation_name,repositories:[]};groups.set(r.installation_id,g);}g.repositories.push({repoId:r.repo_id,fullName:r.full_name,role:r.role,scopeCheckedAt:iso(r.scope_checked_at),scopeState:scopeFresh(r)?'fresh':r.scope_checked_at?'stale':'unknown'});}
    res.json({items:[...groups.values()]});
  });
  const scoped=Router({mergeParams:true});
  scoped.get('/connection',async(req,res)=>{
    const s=parseScope(req),user=session(res).user_id;
    const result=await transaction(db,async tx=>{
      const repo=await requireScope(tx,s,user);const h=await feedHead(tx,s);
      const metrics=await one<{lag:number|null}>(tx,"SELECT EXTRACT(EPOCH FROM now()-min(created_at))::float8 lag FROM work_items WHERE installation_id=$1 AND repo_id=$2 AND state IN ('pending','leased') AND next_at<=now()",[s.installationId,s.repoId]);
      return {scopeState:'fresh',lastScopeCheckAt:iso(repo.scope_checked_at),lastSyncAt:iso(repo.last_sync_at),coverage:repo.coverage,workerLagSeconds:metrics?.lag==null?null:Math.max(0,metrics.lag),streamEpoch:h.epoch,mode:config.mode};
    },'REPEATABLE READ');res.json(result);
  });
  scoped.use(runsRouter(db,config),recoveriesRouter(db,config),logsRouter(db,config),streamRouter(db));
  api.use('/installations/:installationId/repositories/:repoId',scoped);
  api.use((_req,_res,next)=>next(new DomainError(404,'not_found','Resource not found or inaccessible.')));
  app.use('/api/v1',api);
  app.use('/api',(_req,_res,next)=>next(new DomainError(404,'not_found','Resource not found or inaccessible.')));
  const dir=opts.staticDir??resolve('apps/web/dist');
  if(existsSync(dir)){app.use(express.static(dir,{index:false}));app.get(/.*/,(_req,res)=>res.sendFile(resolve(dir,'index.html')));}
  const errors:ErrorRequestHandler=(err:unknown,_req,res,_next)=>{
    if(res.headersSent){res.end();return;}
    let error:DomainError;
    if(err instanceof DomainError)error=err;
    else if(err instanceof ZodError)error=new DomainError(422,'invalid_input','Check the supplied fields.');
    else if(typeof err==='object'&&err!==null&&'type' in err&&err.type==='entity.too.large')error=new DomainError(413,'payload_too_large','Request exceeds the permitted size.');
    else if(typeof err==='object'&&err!==null&&'type' in err&&['entity.parse.failed','encoding.unsupported'].includes(String(err.type)))error=new DomainError(400,'invalid_body','Malformed request body.');
    else {error=new DomainError(503,'service_unavailable','Service temporarily unavailable.');logEvent('api.error',{requestId:String(res.locals.requestId),errorClass:err instanceof Error?err.name:'Unknown'});}
    if(error.status===429)res.set('Retry-After',String(error.details?.retryAfter??60));
    res.status(error.status).json({error:{code:error.code,message:error.message,requestId:String(res.locals.requestId),...(error.details?{details:error.details}:{})}});
  };
  app.use(errors);return app;
}
