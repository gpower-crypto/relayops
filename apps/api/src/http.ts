import {createHmac,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import type {Request} from 'express';
import {Scope,Id,AttemptNumber} from '../../../packages/contracts/src/index.ts';
import {DomainError} from '../../../packages/domain/src/errors.ts';
export const Uuid=z.string().uuid();
export const parseScope=(req:Request)=>Scope.parse({installationId:req.params.installationId,repoId:req.params.repoId});
export const parseRun=(req:Request)=>Id.parse(req.params.runId);
export const parseAttempt=(req:Request)=>AttemptNumber.parse(z.coerce.number().parse(req.params.n));
export const parseJob=(req:Request)=>Id.parse(req.params.jobId);
export const Limit=z.coerce.number().int().min(1).max(100).default(50);
const key=(secret:string,binding:string,payload:string)=>createHmac('sha256',secret).update(binding+'\n'+payload).digest('base64url');
export function pageCursor(secret:string,binding:string,data:unknown){
  const payload=Buffer.from(JSON.stringify(data)).toString('base64url');
  return payload+'.'+key(secret,binding,payload);
}
export function readPageCursor<T>(secret:string,binding:string,value:string|undefined,schema:z.ZodType<T>):T|undefined{
  if(!value)return undefined;
  try{
    const [payload,signature,...rest]=value.split('.');
    if(!payload||!signature||rest.length||value.length>2048)throw new Error();
    const expected=key(secret,binding,payload);
    const sig=Buffer.from(signature);const exp=Buffer.from(expected);
    if(sig.length!==exp.length||!timingSafeEqual(sig,exp))throw new Error();
    return schema.parse(JSON.parse(Buffer.from(payload,'base64url').toString('utf8')));
  }catch{throw new DomainError(400,'invalid_cursor','This page cursor no longer matches the selected filters.');}
}
