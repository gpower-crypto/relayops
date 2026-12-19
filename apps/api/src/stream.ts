import {Router,type Response} from 'express';
import {setTimeout as sleep} from 'node:timers/promises';
import {cursorUsable,decodeCursor,encodeCursor} from '../../../packages/contracts/src/primitives.ts';
import {transaction,type Database} from '../../../packages/db/src/db.ts';
import {requireScope} from '../../../packages/db/src/scoped-queries.ts';
import {feedHead,feedAfter} from '../../../packages/domain/src/feed.ts';
import {DomainError} from '../../../packages/domain/src/errors.ts';
import {logEvent} from '../../../packages/domain/src/runtime.ts';
import {parseScope} from './http.ts';
import {loadSession,session} from './auth.ts';
async function write(res:Response,data:string):Promise<boolean>{
  if(res.destroyed||res.writableEnded)return false;
  if(res.write(data))return true;
  return new Promise(resolve=>{
    let settled=false;const finish=(ok:boolean)=>{if(settled)return;settled=true;clearTimeout(timer);res.off('drain',drain);res.off('close',close);resolve(ok);};
    const drain=()=>finish(true),close=()=>finish(false),timer=setTimeout(()=>finish(false),5000);
    res.once('drain',drain);res.once('close',close);
  });
}
export function streamRouter(db:Database){
  const router=Router({mergeParams:true});const streams=new Map<string,number>();let total=0;
  router.get('/events',async(req,res)=>{
    const s=parseScope(req),auth=session(res);const user=auth.user_id;
    const cursor=req.get('last-event-id')??(typeof req.query.cursor==='string'?req.query.cursor:'');
    const h=await transaction(db,async tx=>{await requireScope(tx,s,user);return feedHead(tx,s);},'REPEATABLE READ');
    if(total>=50||(streams.get(user)??0)>=5)throw new DomainError(429,'rate_limited','Too many active connections.',{retryAfter:15});
    total++;streams.set(user,(streams.get(user)??0)+1);
    let closed=false;res.on('close',()=>{closed=true;});
    res.status(200).set({'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});res.flushHeaders();
    const reset=async(reason:string,revision:string)=>{logEvent('sse.reset',{reason,installationId:s.installationId,repoId:s.repoId});await write(res,'event: reset\ndata: '+JSON.stringify({reason,revision})+'\n\n');};
    try{
      if(!cursorUsable(cursor,{...s,epoch:h.epoch},h.last_seq,h.oldest)){await reset('cursor_invalid',h.last_seq);return;}
      let seq=decodeCursor(cursor).seq,epoch=h.epoch,heartbeat=Date.now();
      if(!await write(res,'event: ready\ndata: '+JSON.stringify({observedAt:new Date().toISOString()})+'\n\n'))return;
      while(!closed){
        const current=await loadSession(db,req,false);if(!current||current.id_hash!==auth.id_hash)break;
        const batch=await transaction(db,async tx=>{await requireScope(tx,s,user);const head=await feedHead(tx,s);if(!cursorUsable(encodeCursor({...s,epoch,seq}),{...s,epoch:head.epoch},head.last_seq,head.oldest))return {head,rows:null};return {head,rows:await feedAfter(tx,s,seq)};},'REPEATABLE READ');
        if(!batch.rows){await reset('cursor_expired',batch.head.last_seq);break;}
        for(const row of batch.rows){
          if(BigInt(row.seq)!==BigInt(seq)+1n){await reset('cursor_gap',batch.head.last_seq);return;}
          const id=encodeCursor({...s,epoch,seq:row.seq});
          if(!await write(res,'id: '+id+'\nevent: change\ndata: '+JSON.stringify({v:1,kind:row.kind,runId:row.run_id,resourceId:row.resource_id,revision:row.resource_version})+'\n\n'))return;
          seq=row.seq;
        }
        epoch=batch.head.epoch;
        if(Date.now()-heartbeat>=15000){if(!await write(res,': heartbeat\n\n'))break;heartbeat=Date.now();}
        if(batch.rows.length<100)await sleep(1000);
      }
    }catch{logEvent('sse.closed',{installationId:s.installationId,repoId:s.repoId});}
    finally{total--;const n=(streams.get(user)??1)-1;if(n<=0)streams.delete(user);else streams.set(user,n);if(!res.writableEnded)res.end();}
  });
  return router;
}
