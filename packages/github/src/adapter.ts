import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { decimalId,parseProviderJson } from '../../contracts/src/primitives.ts';
export type ProviderScope={installationId:string;repoId:string};
export type Access='read'|'write';
export type Token={value:string;expiresAt:number;scope:ProviderScope;access:Access};
export type JsonObject=Record<string,unknown>;
export class ProviderError extends Error {
  readonly code:string;readonly status?:number;readonly retryAfter?:number;
  constructor(code:string,status?:number,retryAfter?:number){super(code);this.name='ProviderError';this.code=code;this.status=status;this.retryAfter=retryAfter;}
}
export function object(value:unknown):JsonObject {
  if(typeof value!=='object'||value===null||Array.isArray(value))throw new ProviderError('invalid_provider_shape');return value as JsonObject;
}
function array(value:unknown):unknown[]{if(!Array.isArray(value))throw new ProviderError('invalid_provider_shape');return value;}
function checkedId(value:unknown){try{return decimalId(value);}catch{throw new ProviderError('invalid_provider_id');}}
function safeSlug(name:string){if(!/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(name)||name.split('/').some(x=>x==='.'||x==='..'))throw new ProviderError('invalid_repository_name');return name.split('/').map(encodeURIComponent).join('/');}
const sameScope=(a:ProviderScope,b:ProviderScope)=>a.installationId===b.installationId&&a.repoId===b.repoId;
function retryAfter(r:Response){const h=r.headers.get('retry-after');const reset=r.headers.get('x-ratelimit-reset');const value=h?Number(h):reset?Number(reset)-Date.now()/1000:undefined;return value!==undefined&&Number.isFinite(value)?Math.min(3600,Math.max(1,Math.ceil(value))):undefined;}
function failure(r:Response){return new ProviderError(r.status===429||r.status===403&&r.headers.get('x-ratelimit-remaining')==='0'||r.status===403&&r.headers.has('retry-after')?'provider_rate_limited':r.status===401||r.status===403?'provider_forbidden':r.status===404||r.status===410?'provider_not_found':'provider_http_error',r.status,retryAfter(r));}
async function boundedBody(r:Response,limit:number):Promise<{bytes:Buffer;truncated:boolean}>{
  const reader=r.body?.getReader();if(!reader)return {bytes:Buffer.alloc(0),truncated:false};
  const parts:Buffer[]=[];let length=0,truncated=false;
  try{while(true){const next=await reader.read();if(next.done)break;const chunk=Buffer.from(next.value);const remaining=limit-length;if(chunk.length>remaining){if(remaining>0)parts.push(chunk.subarray(0,remaining));length+=Math.max(0,remaining);truncated=true;await reader.cancel();break;}parts.push(chunk);length+=chunk.length;}}
  finally{reader.releaseLock();}
  return {bytes:Buffer.concat(parts,length),truncated};
}
async function cancelBody(r:Response){await r.body?.cancel().catch(()=>{});}
function privateIp(ip:string){
  if(isIP(ip)===4){const [a,b]=ip.split('.').map(Number);return a===0||a===10||a===127||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&b===168||a===100&&b>=64&&b<=127||a>=224;}
  // Restrict IPv6 to ordinary global-unicast addresses; deny mapped and local ranges.
  return isIP(ip)!==6||!/^2[0-9a-f]{3}:|^3[0-9a-f]{3}:/i.test(ip);
}
export type AdapterOptions={mode:'github'|'local-simulated';appJwt:()=>Promise<string>;baseUrl?:string;apiVersion?:string;logHosts?:string[];timeoutMs?:number;logTimeoutMs?:number;maxLogBytes?:number};
export class GitHubAdapter {
  readonly base:string;private readonly opts:AdapterOptions;private readonly cache=new Map<string,Token>();
  constructor(opts:AdapterOptions){
    const u=new URL(opts.baseUrl??'https://api.github.com');
    if(u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw new ProviderError('invalid_provider_origin');
    if(opts.mode==='github'&&u.origin!=='https://api.github.com')throw new ProviderError('provider_override_forbidden');
    if(opts.mode==='local-simulated'&&(u.protocol!=='http:'||!['127.0.0.1','localhost','[::1]','simulator'].includes(u.hostname)))throw new ProviderError('invalid_simulator_origin');
    this.base=u.origin;this.opts=opts;
  }
  private async request(path:string,token:string,init:{method?:'GET'|'POST';body?:string;timeoutMs?:number}={}):Promise<Response>{
    try{return await fetch(this.base+path,{method:init.method??'GET',body:init.body,redirect:'manual',signal:AbortSignal.timeout(init.timeoutMs??this.opts.timeoutMs??10000),headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':this.opts.apiVersion??'2026-03-10',...(init.body?{'Content-Type':'application/json'}:{})}});}
    catch{throw new ProviderError('provider_transport');}
  }
  private async json(path:string,token:string,init:{method?:'GET'|'POST';body?:string}={}):Promise<JsonObject>{
    const response=await this.request(path,token,init);
    if(!response.ok){const e=failure(response);await cancelBody(response);throw e;}
    try{const body=await boundedBody(response,8*1024*1024);if(body.truncated)throw new ProviderError('provider_response_too_large');return object(parseProviderJson(body.bytes.toString('utf8')));}
    catch(e){if(e instanceof ProviderError)throw e;throw new ProviderError('invalid_provider_json');}
  }
  async issueRepoToken(s:ProviderScope,access:Access,fresh=false):Promise<Token>{
    const installationId=checkedId(s.installationId),repoId=checkedId(s.repoId),key=installationId+':'+repoId+':'+access;
    const old=this.cache.get(key);if(access==='read'&&!fresh&&old&&old.expiresAt>Date.now()+60000)return old;
    const jwt=await this.opts.appJwt();
    // Numeric repository IDs must remain exact on the wire, even above JS safe integer range.
    const body='{"repository_ids":['+repoId+'],"permissions":{"actions":"'+access+'","metadata":"read"}}';
    const r=await this.json('/app/installations/'+installationId+'/access_tokens',jwt,{method:'POST',body});
    const expiresAt=Date.parse(String(r.expires_at));
    if(typeof r.token!=='string'||!r.token||!Number.isFinite(expiresAt)||expiresAt<=Date.now()+1000)throw new ProviderError('invalid_installation_token');
    if(r.permissions&&object(r.permissions).actions!==access)throw new ProviderError('invalid_token_permissions');
    if(r.repositories&&!array(r.repositories).some(x=>checkedId(object(x).id)===repoId))throw new ProviderError('token_scope_mismatch');
    const token:Token={value:r.token,expiresAt,scope:{installationId,repoId},access};if(access==='read')this.cache.set(key,token);return token;
  }
  invalidate(s:ProviderScope){for(const [k,t] of this.cache)if(sameScope(t.scope,s))this.cache.delete(k);}
  private assertToken(s:ProviderScope,t:Token,access?:Access){if(!sameScope(s,t.scope)||t.expiresAt<=Date.now()||access&&t.access!==access)throw new ProviderError('token_scope_mismatch');}
  private async read(s:ProviderScope,path:string,t?:Token){const token=t??await this.issueRepoToken(s,'read');this.assertToken(s,token);try{return await this.json(path,token.value);}catch(e){if(e instanceof ProviderError&&e.code==='provider_forbidden')this.invalidate(s);throw e;}}
  async validateRepository(s:ProviderScope,t?:Token){
    const token=t??await this.issueRepoToken(s,'read',true);this.assertToken(s,token);
    for(let page=1;page<=5;page++){const r=await this.read(s,'/installation/repositories?per_page=100&page='+page,token);const rows=array(r.repositories).map(object);for(const repo of rows)if(checkedId(repo.id)===s.repoId){if(typeof repo.full_name!=='string')throw new ProviderError('invalid_repository_name');safeSlug(repo.full_name);return {repoId:s.repoId,fullName:repo.full_name};}if(rows.length<100)break;}
    throw new ProviderError('provider_forbidden',403);
  }
  private actions(name:string){return '/repos/'+safeSlug(name)+'/actions';}
  private checkedRun(s:ProviderScope,r:JsonObject,runId?:string,attempt?:number){
    const id=checkedId(r.id);if(checkedId(object(r.repository).id)!==s.repoId||runId!==undefined&&id!==runId||attempt!==undefined&&r.run_attempt!==attempt)throw new ProviderError('provider_identity_mismatch');return r;
  }
  async listRuns(s:ProviderScope,name:string,since:string,page=1){const r=await this.read(s,this.actions(name)+'/runs?per_page=100&page='+page+'&created='+encodeURIComponent('>='+since));return {runs:array(r.workflow_runs).map(x=>this.checkedRun(s,object(x))),totalCount:typeof r.total_count==='number'?r.total_count:null};}
  async getRun(s:ProviderScope,name:string,runId:string,t?:Token){return this.checkedRun(s,await this.read(s,this.actions(name)+'/runs/'+checkedId(runId),t),runId);}
  async getAttempt(s:ProviderScope,name:string,runId:string,attempt:number){if(!Number.isInteger(attempt)||attempt<1||attempt>10000)throw new ProviderError('invalid_attempt');return this.checkedRun(s,await this.read(s,this.actions(name)+'/runs/'+checkedId(runId)+'/attempts/'+attempt),runId,attempt);}
  async getWorkflow(s:ProviderScope,name:string,workflowId:string,t?:Token){const r=await this.read(s,this.actions(name)+'/workflows/'+checkedId(workflowId),t);if(checkedId(r.id)!==workflowId)throw new ProviderError('provider_identity_mismatch');return r;}
  async listAttemptJobs(s:ProviderScope,name:string,runId:string,attempt:number,page=1){
    if(!Number.isInteger(attempt)||attempt<1||attempt>10000)throw new ProviderError('invalid_attempt');
    const r=await this.read(s,this.actions(name)+'/runs/'+checkedId(runId)+'/attempts/'+attempt+'/jobs?per_page=100&page='+page);
    return {jobs:array(r.jobs).map(value=>{const j=object(value);checkedId(j.id);if(checkedId(j.run_id)!==runId||j.run_attempt!==undefined&&j.run_attempt!==attempt)throw new ProviderError('provider_identity_mismatch');return j;}),totalCount:typeof r.total_count==='number'?r.total_count:null};
  }
  async rerunFailedJobsOnce(s:ProviderScope,name:string,runId:string,t:Token):Promise<{kind:'accepted'|'ambiguous';code?:string;retryAfter?:number}>{
    this.assertToken(s,t,'write');const path=this.actions(name)+'/runs/'+checkedId(runId)+'/rerun-failed-jobs';
    try{const response=await this.request(path,t.value,{method:'POST',body:'{"enable_debug_logging":false}'});const status=response.status;const e=status===201?null:failure(response);await cancelBody(response);return e?{kind:'ambiguous',code:e.code,retryAfter:e.retryAfter}:{kind:'accepted'};}
    catch{return {kind:'ambiguous',code:'provider_transport'};}
  }
  private async redirectAllowed(location:string){
    let u:URL;try{u=new URL(location,this.base);}catch{throw new ProviderError('log_redirect_denied');}
    if(u.username||u.password||u.hash)throw new ProviderError('log_redirect_denied');
    if(this.opts.mode==='local-simulated'){
      if(u.origin!==this.base||!u.pathname.startsWith('/logs/download/'))throw new ProviderError('log_redirect_denied');
    }else{
      if(u.protocol!=='https:'||u.port||isIP(u.hostname)||!(this.opts.logHosts??[]).includes(u.hostname))throw new ProviderError('log_redirect_denied');
      const addresses=await lookup(u.hostname,{all:true}).catch(()=>[]);if(!addresses.length||addresses.some(a=>privateIp(a.address)))throw new ProviderError('log_redirect_denied');
    }
    return u.href;
  }
  async downloadJobLog(s:ProviderScope,name:string,jobId:string){
    const token=await this.issueRepoToken(s,'read');this.assertToken(s,token);
    const timeout=this.opts.logTimeoutMs??30000;
    const first=await this.request(this.actions(name)+'/jobs/'+checkedId(jobId)+'/logs',token.value,{timeoutMs:timeout});
    let response=first;
    if(first.status===302){const location=first.headers.get('location');await cancelBody(first);if(!location)throw new ProviderError('log_redirect_denied');const url=await this.redirectAllowed(location);try{response=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(timeout),headers:{Accept:'text/plain, application/octet-stream'}});}catch{throw new ProviderError('provider_transport');}}
    if(!response.ok){const error=failure(response);await cancelBody(response);throw error;}
    const contentType=response.headers.get('content-type')?.split(';')[0]?.toLowerCase();if(contentType!=='text/plain'&&contentType!=='application/octet-stream'){await cancelBody(response);throw new ProviderError('invalid_log_content_type');}
    return boundedBody(response,this.opts.maxLogBytes??20*1024*1024);
  }
}
