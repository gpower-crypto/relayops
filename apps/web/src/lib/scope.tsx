import {createContext,useContext,useEffect,useMemo,useState,type ReactNode} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Navigate,useParams} from 'react-router-dom';
import type {z,ZodType} from 'zod';
import {Scope,WorkspaceResponse,ConnectionResponse,RunListResponse,FeedEvent} from '../../../../packages/contracts/src/index.ts';
import {apiBase,scopeApi,scopePath,request,isScopeDenied} from './api.ts';
import {useSession,type Session} from './session.tsx';
import {PageMessage} from '../components/common.tsx';
type Workspaces=z.infer<typeof WorkspaceResponse>;
type Repo=Workspaces['items'][number]['repositories'][number];
type Connection=z.infer<typeof ConnectionResponse>;
export type StreamState='connecting'|'live'|'reconnecting'|'offline';
type ScopeContextValue={scope:Scope;repo:Repo;session:Session;prefix:readonly string[];api:string;path:string;stream:StreamState;connection:Connection|null;canMutate:boolean;workspaces:Workspaces;invalidate:()=>void};
const Context=createContext<ScopeContextValue|null>(null);
export function useScope(){const v=useContext(Context);if(!v)throw new Error('Scope context missing');return v;}
export function useWorkspaces(){
  const {session}=useSession();
  return useQuery({queryKey:[session?.sessionEpoch??'anonymous','workspaces'],queryFn:({signal})=>request(apiBase+'/workspaces',WorkspaceResponse,{signal}),enabled:!!session,retry:false,refetchInterval:30000});
}
function useClock(){const [now,setNow]=useState(Date.now);useEffect(()=>{const id=setInterval(()=>setNow(Date.now()),5000);return()=>clearInterval(id);},[]);return now;}
function useStream(sessionEpoch:string,scope:Scope,enabled:boolean){
  const qc=useQueryClient();
  const prefix=useMemo(()=>[sessionEpoch,scope.installationId,scope.repoId],[sessionEpoch,scope.installationId,scope.repoId]);
  const [state,setState]=useState<StreamState>('connecting');
  const [revoked,setRevoked]=useState(false);
  useEffect(()=>{
    setState('connecting');setRevoked(false);
    if(!enabled)return;
    let disposed=false,stream:EventSource|null=null,retryTimer:ReturnType<typeof setTimeout>|undefined,invalidator:ReturnType<typeof setTimeout>|undefined,live=false;
    const abort=new AbortController(),path=scopeApi(scope);
    const invalidate=()=>{if(invalidator)return;invalidator=setTimeout(()=>{invalidator=undefined;if(!disposed)void qc.invalidateQueries({queryKey:prefix,predicate:q=>!['logLines','logSearch'].includes(String(q.queryKey[3]))});},100);};
    const probe=()=>{void qc.invalidateQueries({queryKey:[sessionEpoch,'workspaces']});void qc.invalidateQueries({queryKey:[...prefix,'connection']});void qc.invalidateQueries({queryKey:['relayops-session']});};
    const reconnect=()=>{if(disposed)return;stream?.close();stream=null;live=false;setState(navigator.onLine?'reconnecting':'offline');retryTimer=setTimeout(()=>{void connect();},1000);};
    async function connect(){
      try{
        const snapshot=await request(path+'/runs?status=all&limit=1',RunListResponse,{signal:abort.signal});
        if(disposed)return;
        const source=new EventSource(path+'/events?cursor='+encodeURIComponent(snapshot.cursor));stream=source;
        source.addEventListener('ready',()=>{if(disposed||stream!==source)return;live=true;setState('live');invalidate();probe();});
        source.addEventListener('change',event=>{
          if(disposed||stream!==source)return;
          try{const parsed=FeedEvent.safeParse(JSON.parse((event as MessageEvent<string>).data));if(!parsed.success){reconnect();return;}
            if(parsed.data.kind==='scope.revoked'){setRevoked(true);source.close();live=false;probe();return;}
            invalidate();
          }catch{reconnect();}
        });
        source.addEventListener('reset',()=>{if(stream===source){invalidate();reconnect();}});
        source.onerror=()=>{if(disposed||stream!==source)return;live=false;setState(navigator.onLine?'reconnecting':'offline');probe();invalidate();if(source.readyState===EventSource.CLOSED)reconnect();};
      }catch(e){if(disposed||abort.signal.aborted)return;if(isScopeDenied(e)){setRevoked(true);probe();return;}reconnect();}
    }
    void connect();
    const fallback=setInterval(()=>{if(!live){invalidate();probe();}},15000);
    const online=()=>{if(!disposed){setState('reconnecting');probe();invalidate();}};
    const offline=()=>{live=false;setState('offline');};
    window.addEventListener('online',online);window.addEventListener('offline',offline);
    return()=>{disposed=true;abort.abort();stream?.close();clearTimeout(retryTimer);clearTimeout(invalidator);clearInterval(fallback);window.removeEventListener('online',online);window.removeEventListener('offline',offline);};
  },[sessionEpoch,scope.installationId,scope.repoId,enabled,qc,prefix]); // stable scoped identity, not query data
  return {state,revoked,prefix};
}
function ActiveScope({scope,repo,workspaces,session,children}:{scope:Scope;repo:Repo;workspaces:Workspaces;session:Session;children:ReactNode}){
  const qc=useQueryClient(),now=useClock();
  const prefix=useMemo(()=>[session.sessionEpoch,scope.installationId,scope.repoId],[session.sessionEpoch,scope.installationId,scope.repoId]);
  const connection=useQuery({queryKey:[...prefix,'connection'],queryFn:({signal})=>request(scopeApi(scope)+'/connection',ConnectionResponse,{signal}),retry:false,refetchInterval:15000});
  const checked=connection.data?.lastScopeCheckAt??repo.scopeCheckedAt;
  const fresh=!!checked&&now-Date.parse(checked)<=120000&&repo.scopeState!=='revoked';
  const denied=isScopeDenied(connection.error);
  const stream=useStream(session.sessionEpoch,scope,fresh&&!denied);
  const allowed=fresh&&!denied&&!stream.revoked;
  useEffect(()=>{return()=>{void qc.cancelQueries({queryKey:prefix});qc.removeQueries({queryKey:prefix});const p='relayops.pending:'+prefix.join(':')+':';for(let i=sessionStorage.length-1;i>=0;i--){const k=sessionStorage.key(i);if(k?.startsWith(p))sessionStorage.removeItem(k);}};},[qc,prefix]);
  useEffect(()=>{if(!allowed){void qc.cancelQueries({queryKey:prefix,predicate:q=>q.queryKey[3]!=='connection'});qc.removeQueries({queryKey:prefix,predicate:q=>q.queryKey[3]!=='connection'});}},[allowed,prefix,qc]);
  if(!allowed)return <PageMessage title="Repository access is unavailable" description="Authorization could not be confirmed or has expired. Private execution data is hidden until access is revalidated." actionLabel="Retry authorization" onAction={()=>{void connection.refetch();void qc.invalidateQueries({queryKey:[session.sessionEpoch,'workspaces']});}} back="/workspaces"/>;
  return <Context.Provider value={{scope,repo,session,prefix,api:scopeApi(scope),path:scopePath(scope),stream:stream.state,connection:connection.data??null,canMutate:stream.state==='live'&&!!connection.data&&!connection.isError,workspaces,invalidate:()=>{void qc.invalidateQueries({queryKey:prefix,predicate:q=>!['logLines','logSearch'].includes(String(q.queryKey[3]))});}}}>{children}</Context.Provider>;
}
export function ScopeProvider({children}:{children:ReactNode}){
  const params=useParams(),{session}=useSession(),workspaces=useWorkspaces();
  const parsed=Scope.safeParse({installationId:params.installationId,repoId:params.repoId});
  if(!session)return <Navigate to="/login" replace/>;
  if(!parsed.success)return <Navigate to="/workspaces" replace/>;
  if(workspaces.isPending)return <PageMessage title="Checking repository access" description="Loading your authorized workspaces." busy/>;
  if(!workspaces.data)return <PageMessage title="Could not load workspaces" description="Check your connection and try again." actionLabel="Retry" onAction={()=>void workspaces.refetch()} back="/workspaces"/>;
  const repo=workspaces.data.items.find(i=>i.installationId===parsed.data.installationId)?.repositories.find(r=>r.repoId===parsed.data.repoId);
  if(!repo)return <PageMessage title="Repository not available" description="This repository is missing or you no longer have access." back="/workspaces"/>;
  return <ActiveScope key={session.sessionEpoch+':'+parsed.data.installationId+':'+parsed.data.repoId} scope={parsed.data} repo={repo} workspaces={workspaces.data} session={session}>{children}</ActiveScope>;
}
export function useScopedQuery<T>(key:readonly unknown[],endpoint:string,schema:ZodType<T>,options:{enabled?:boolean;poll?:number|false;gcTime?:number}={}){
  const s=useScope();return useQuery({queryKey:[...s.prefix,...key],queryFn:({signal})=>request(s.api+endpoint,schema,{signal}),enabled:options.enabled!==false,retry:false,refetchInterval:options.poll!==undefined?options.poll:s.stream==='live'?false:15000,gcTime:options.gcTime});
}
