import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {randomUUID} from 'node:crypto';
import {parseProviderJson} from '../../packages/contracts/src/primitives.ts';
export type Fault='normal'|'timeout_after_effect'|'timeout_no_effect'|'rejected_403'|'server_error'|'rate_limited';
type SimRun={id:number;workflow_id:number;name:string;run_number:number;run_attempt:number;status:string;conclusion:string|null;head_sha:string;head_branch:string;event:string;actor:{login:string};created_at:string;updated_at:string;run_started_at:string;repository:{id:number;full_name:string}};
type SimRepo={installationId:string;id:string;fullName:string;workflowId:string;runs:SimRun[];revoked:boolean;fault:Fault;logRedirect:'normal'|'denied'|'second_redirect';result:'success'|'failure'};
type Token={installationId:string;repoId:string;access:'read'|'write'};
const json=(res:ServerResponse,status:number,value:unknown,headers:Record<string,string>={})=>{res.writeHead(status,{'Content-Type':'application/json',...headers});res.end(JSON.stringify(value));};
async function body(req:IncomingMessage){const parts:Buffer[]=[];let total=0;for await(const chunk of req){const b=Buffer.from(chunk);total+=b.length;if(total>65536)throw new Error('body_cap');parts.push(b);}return parseProviderJson(Buffer.concat(parts).toString('utf8'));}
const clone=<T,>(x:T):T=>JSON.parse(JSON.stringify(x)) as T;
export function createSimulator(options:{appJwt:string;controlSecret?:string;runsPerRepo?:number;logBytes?:Buffer;now?:number}={appJwt:'fixture-app-jwt'}){
  const at=options.now??Date.now(),count=options.runsPerRepo??8;
  const repos:SimRepo[]=[['101','501','example/acme-web','42'],['102','502','example/other-team','43'],['101','503','example/restricted','44']].map(([installationId,id,fullName,workflowId],index)=>({installationId,id,fullName,workflowId,revoked:false,fault:'normal',logRedirect:'normal',result:'success',runs:Array.from({length:count},(_,i)=>({id:81042+index*100000-i,workflow_id:Number(workflowId),name:i%2?'API checks':'CI',run_number:1842-i,run_attempt:i===0?1:1+i%3,status:'completed',conclusion:i%3===0?'failure':'success',head_sha:'8c21de4b7f1f83d7130000000000000000000000',head_branch:i%4?'feature/auth':'main',event:'push',actor:{login:'dev-example'},created_at:new Date(at-180000-i*600000).toISOString(),updated_at:new Date(at-38000-i*600000).toISOString(),run_started_at:new Date(at-180000-i*600000).toISOString(),repository:{id:Number(id),full_name:fullName}}))}));
  const tokens=new Map<string,Token>(),history=new Map<string,SimRun>(),progress=new Map<number,number>();
  const ledger:{repoId:string;runId:string;sourceAttempt:number;fault:Fault}[]=[];
  const tokenRequests:{installationId:string;repoId:string;access:string}[]=[];
  const logRequests:{authorization:string|null}[]=[];
  const repoFor=(id:string)=>repos.find(r=>r.id===id);
  const key=(r:SimRun,n:number)=>r.id+':'+n;
  for(const repo of repos)for(const run of repo.runs)for(let n=1;n<=run.run_attempt;n++)history.set(key(run,n),{...clone(run),run_attempt:n,conclusion:n===run.run_attempt?run.conclusion:'failure'});
  const advance=(repo:SimRepo,run:SimRun)=>{const p=progress.get(run.id);if(p===undefined)return;progress.set(run.id,p+1);if(p===0)return;run.status=p===1?'queued':p===2?'in_progress':'completed';run.conclusion=p>=3?repo.result:null;run.updated_at=new Date(at+p*1000).toISOString();history.set(key(run,run.run_attempt),clone(run));if(p>=3)progress.delete(run.id);};
  const trigger=(run:SimRun)=>{history.set(key(run,run.run_attempt),clone(run));run.run_attempt++;run.status='queued';run.conclusion=null;progress.set(run.id,0);history.set(key(run,run.run_attempt),clone(run));};
  const jobId=(run:SimRun,n:number,index:number)=>run.id*1000+n*10+index;
  const server=createServer(async(req,res)=>{
    try{
      const url=new URL(req.url??'/','http://simulator'),path=url.pathname,method=req.method??'GET';const auth=req.headers.authorization??'';
      if(path==='/health'){return json(res,200,{ok:true});}
      if(path==='/__control'&&options.controlSecret&&req.headers['x-simulator-control']===options.controlSecret){
        if(method==='GET')return json(res,200,{ledger,tokenRequests,logRequests});
        const input=await body(req) as Record<string,unknown>;const repo=repoFor(String(input.repoId??'501'));if(!repo)return json(res,404,{});
        if(input.fault&&['normal','timeout_after_effect','timeout_no_effect','rejected_403','server_error','rate_limited'].includes(String(input.fault)))repo.fault=input.fault as Fault;
        if(typeof input.revoked==='boolean')repo.revoked=input.revoked;
        if(input.result==='success'||input.result==='failure')repo.result=input.result;
        if(input.logRedirect==='normal'||input.logRedirect==='denied'||input.logRedirect==='second_redirect')repo.logRedirect=input.logRedirect;
        if(input.externalRerun===true){const run=repo.runs.find(r=>String(r.id)===String(input.runId??repo.runs[0]?.id));if(run)trigger(run);}
        return json(res,200,{ok:true});
      }
      const issue=path.match(/^\/app\/installations\/(\d+)\/access_tokens$/);
      if(issue&&method==='POST'){
        if(auth!=='Bearer '+options.appJwt)return json(res,401,{});
        const input=await body(req) as {repository_ids?:unknown[];permissions?:{actions?:string;metadata?:string}};
        if(input.repository_ids?.length!==1||!['read','write'].includes(input.permissions?.actions??'')||input.permissions?.metadata!=='read')return json(res,422,{});
        const repo=repoFor(String(input.repository_ids[0]));if(!repo||repo.installationId!==issue[1]||repo.revoked)return json(res,403,{});
        const access=input.permissions.actions as 'read'|'write',token=randomUUID();tokens.set(token,{installationId:repo.installationId,repoId:repo.id,access});tokenRequests.push({installationId:repo.installationId,repoId:repo.id,access});
        return json(res,201,{token,expires_at:new Date(Date.now()+3600000).toISOString(),permissions:{actions:access,metadata:'read'},repositories:[{id:Number(repo.id),full_name:repo.fullName}]});
      }
      if(path.startsWith('/logs/download/')){
        logRequests.push({authorization:req.headers.authorization??null});if(req.headers.authorization)return json(res,403,{});
        if(path.endsWith('/redirect')){res.writeHead(302,{Location:'/logs/download/final'});return res.end();}
        res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});return res.end(options.logBytes??Buffer.from('first line\nERROR registry timeout\nlast line\n'));
      }
      const token=tokens.get(auth.replace(/^Bearer /,'')),repo=token?repoFor(token.repoId):undefined;
      if(!token||!repo||repo.revoked)return json(res,403,{});
      if(path==='/installation/repositories'&&method==='GET')return json(res,200,{total_count:1,repositories:[{id:Number(repo.id),full_name:repo.fullName}]});
      const prefix='/repos/'+repo.fullName+'/actions';if(!path.startsWith(prefix+'/'))return json(res,404,{});
      const route=path.slice(prefix.length);
      if(route==='/runs'&&method==='GET'){const page=Math.max(1,Number(url.searchParams.get('page')??1));for(const r of repo.runs)advance(repo,r);const since=url.searchParams.get('created')?.replace(/^>=/,'');const runs=repo.runs.filter(r=>!since||r.created_at>=since);return json(res,200,{total_count:runs.length,workflow_runs:runs.slice((page-1)*100,page*100)});}
      const workflow=route.match(/^\/workflows\/(\d+)$/);if(workflow&&method==='GET')return workflow[1]===repo.workflowId?json(res,200,{id:Number(repo.workflowId),state:'active',name:'CI'}):json(res,404,{});
      const logs=route.match(/^\/jobs\/(\d+)\/logs$/);if(logs&&method==='GET'){
        const exists=repo.runs.some(r=>Array.from({length:r.run_attempt},(_,i)=>i+1).some(n=>[1,2,3].some(i=>String(jobId(r,n,i))===logs[1])));if(!exists)return json(res,404,{});
        const location=repo.logRedirect==='denied'?'http://169.254.169.254/private':repo.logRedirect==='second_redirect'?'/logs/download/redirect':'/logs/download/'+logs[1];res.writeHead(302,{Location:location});return res.end();
      }
      const m=route.match(/^\/runs\/(\d+)(?:\/attempts\/(\d+)(\/jobs)?|\/(rerun-failed-jobs))?$/);
      if(!m)return json(res,404,{});const run=repo.runs.find(r=>String(r.id)===m[1]);if(!run)return json(res,404,{});
      if(m[4]&&method==='POST'){
        if(token.access!=='write')return json(res,403,{});const input=await body(req) as Record<string,unknown>;if(input.enable_debug_logging!==false)return json(res,422,{});
        const fault=repo.fault;ledger.push({repoId:repo.id,runId:String(run.id),sourceAttempt:run.run_attempt,fault});
        if(fault==='timeout_after_effect'){trigger(run);req.socket.destroy();return;}
        if(fault==='timeout_no_effect'){req.socket.destroy();return;}
        if(fault==='rejected_403')return json(res,403,{});
        if(fault==='server_error')return json(res,503,{});
        if(fault==='rate_limited')return json(res,429,{}, {'Retry-After':'60'});
        if(run.status!=='completed'||run.conclusion!=='failure')return json(res,409,{});
        trigger(run);res.writeHead(201);return res.end();
      }
      if(method!=='GET')return json(res,405,{});
      if(!m[2]){advance(repo,run);return json(res,200,run);}
      const n=Number(m[2]),attempt=history.get(key(run,n));if(!attempt)return json(res,404,{});
      if(m[3]){
        const jobs=['Unit tests','Build','Lint'].map((name,i)=>({id:jobId(run,n,i+1),run_id:run.id,run_attempt:n,name,status:attempt.status,conclusion:attempt.status==='completed'?(i===0?attempt.conclusion:'success'):null,started_at:attempt.run_started_at,completed_at:attempt.status==='completed'?attempt.updated_at:null,steps:[{number:1,name:'Install dependencies',status:attempt.status,conclusion:attempt.status==='completed'?(i===0?attempt.conclusion:'success'):null}]}));return json(res,200,{total_count:jobs.length,jobs});
      }
      return json(res,200,attempt);
    }catch{if(!res.headersSent)json(res,400,{error:'fixture_request_invalid'});else res.end();}
  });
  return {server,ledger,tokenRequests,logRequests,repos,setFault:(repoId:string,fault:Fault)=>{const r=repoFor(repoId);if(r)r.fault=fault;},revoke:(repoId:string)=>{const r=repoFor(repoId);if(r)r.revoked=true;},setLogRedirect:(repoId:string,value:SimRepo['logRedirect'])=>{const r=repoFor(repoId);if(r)r.logRedirect=value;}};
}
