import type {ZodType} from 'zod';
import {ErrorEnvelope,type Scope} from '../../../../packages/contracts/src/index.ts';
export const apiBase='/api/v1';
export const scopeApi=(s:Scope)=>apiBase+'/installations/'+encodeURIComponent(s.installationId)+'/repositories/'+encodeURIComponent(s.repoId);
export const scopePath=(s:Scope)=>'/i/'+encodeURIComponent(s.installationId)+'/r/'+encodeURIComponent(s.repoId);
export class ApiError extends Error{
  readonly status:number;readonly code:string;readonly requestId:string|null;
  constructor(status:number,code:string,message:string,requestId:string|null=null){super(message);this.name='ApiError';this.status=status;this.code=code;this.requestId=requestId;}
}
export async function request<T>(path:string,schema:ZodType<T>,options:RequestInit={}):Promise<T>{
  const headers=new Headers(options.headers);headers.set('Accept','application/json');if(options.body)headers.set('Content-Type','application/json');
  const response=await fetch(path,{...options,headers,credentials:'same-origin',cache:'no-store'});
  let body:unknown;try{body=await response.json();}catch{throw new ApiError(response.status,'invalid_response','The service returned an unexpected response.');}
  if(!response.ok){const err=ErrorEnvelope.safeParse(body);throw err.success?new ApiError(response.status,err.data.error.code,err.data.error.message,err.data.error.requestId):new ApiError(response.status,'service_unavailable','The service is temporarily unavailable.');}
  const data=schema.safeParse(body);if(!data.success)throw new ApiError(502,'contract_mismatch','The response could not be validated. Refresh and try again.');
  return data.data;
}
export async function post<T>(path:string,schema:ZodType<T>,csrf:string,body:unknown,headers:Record<string,string>={}){
  return request(path,schema,{method:'POST',body:JSON.stringify(body),headers:{'X-CSRF-Token':csrf,...headers}});
}
export function queryString(values:Record<string,string|number|undefined|null>){
  const q=new URLSearchParams();for(const [k,v] of Object.entries(values))if(v!==null&&v!==undefined&&v!=='')q.set(k,String(v));const s=q.toString();return s?'?'+s:'';
}
export const isUnauthorized=(e:unknown)=>e instanceof ApiError&&e.status===401;
export const isScopeDenied=(e:unknown)=>e instanceof ApiError&&(e.status===401||e.status===404||e.code==='scope_unverified');
