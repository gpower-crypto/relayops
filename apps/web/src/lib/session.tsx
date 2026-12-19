import {createContext,useContext,type ReactNode,useCallback} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {SessionResponse} from '../../../../packages/contracts/src/index.ts';
import type {z} from 'zod';
import {apiBase,request,isUnauthorized,ApiError} from './api.ts';
export type Session=z.infer<typeof SessionResponse>;
const key=['relayops-session'] as const;
function clearPending(){
  for(let i=sessionStorage.length-1;i>=0;i--){const k=sessionStorage.key(i);if(k?.startsWith('relayops.pending:'))sessionStorage.removeItem(k);}
}
type State={session:Session|null;loading:boolean;error:unknown;refresh:()=>void;login:(login:string,password:string)=>Promise<void>;logout:()=>Promise<void>};
const SessionContext=createContext<State|null>(null);
export function SessionProvider({children}:{children:ReactNode}){
  const qc=useQueryClient();
  const q=useQuery({queryKey:key,queryFn:async({signal})=>{try{return await request(apiBase+'/session',SessionResponse,{signal});}catch(e){if(isUnauthorized(e)){clearPending();qc.removeQueries({predicate:x=>x.queryKey[0]!==key[0]});return null;}throw e;}},retry:false,refetchInterval:60000,staleTime:15000});
  const purge=useCallback(async()=>{await qc.cancelQueries({predicate:x=>x.queryKey[0]!==key[0]});qc.removeQueries({predicate:x=>x.queryKey[0]!==key[0]});clearPending();},[qc]);
  async function login(login:string,password:string){const s=await request(apiBase+'/session',SessionResponse,{method:'POST',body:JSON.stringify({login,password})});await purge();qc.setQueryData(key,s);}
  async function logout(){const s=q.data;if(!s)return;const response=await fetch(apiBase+'/session',{method:'DELETE',credentials:'same-origin',headers:{'X-CSRF-Token':s.csrfToken}});if(!response.ok&&response.status!==401)throw new ApiError(response.status,'logout_failed','Sign-out could not be confirmed. Try again.');await purge();qc.setQueryData(key,null);}
  return <SessionContext.Provider value={{session:q.data??null,loading:q.isPending,error:q.error,refresh:()=>{void q.refetch();},login,logout}}>{children}</SessionContext.Provider>;
}
export function useSession(){const state=useContext(SessionContext);if(!state)throw new Error('SessionProvider missing');return state;}
