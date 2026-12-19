import type {ReactNode} from 'react';
import {Link} from 'react-router-dom';
import {ApiError} from '../lib/api.ts';
export function Brand(){return <span className="brand"><span className="brand-symbol" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22"><path d="M4 15 9 6l4 11 6-10" stroke="currentColor" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg></span>RelayOps</span>;}
export const labelFor=(s:string)=>s.replaceAll('_',' ').replace(/^./,c=>c.toUpperCase());
export function StatusLabel({status,conclusion}:{status:string;conclusion?:string|null}){
  const value=conclusion??status;const tone=['success','resolved_success','fresh'].includes(value)?'success':['failure','timed_out','resolved_failure','rejected_no_send'].includes(value)?'failure':['in_progress','queued','requested','waiting','pending'].includes(value)?'active':['uncertain','blocked_unknown','stale','unknown'].includes(value)?'warning':'neutral';
  return <span className={'status status-'+tone}><span aria-hidden="true">{tone==='success'?'✓':tone==='failure'?'⊗':tone==='warning'?'△':tone==='active'?'◌':'○'}</span> {labelFor(value)}</span>;
}
export function ErrorNotice({error,onRetry}:{error:unknown;onRetry?:()=>void}){
  return <div className="notice notice-error" role="alert"><div><strong>Unable to load this view</strong><p>{error instanceof ApiError?error.message:'Check your connection and try again.'}</p>{error instanceof ApiError&&error.requestId&&<small>Request {error.requestId.slice(0,8)}</small>}</div>{onRetry&&<button className="button" onClick={onRetry}>Retry</button>}</div>;
}
export function PageMessage({title,description,busy,actionLabel,onAction,back}:{title:string;description:string;busy?:boolean;actionLabel?:string;onAction?:()=>void;back?:string}){
  return <main className="center-page"><div className="center-card"><Brand/><h1>{title}</h1><p role={busy?'status':undefined}>{description}</p>{busy&&<div className="loading-line" aria-hidden="true"/>}<div className="actions">{actionLabel&&onAction&&<button className="button primary" onClick={onAction}>{actionLabel}</button>}{back&&<Link className="button" to={back}>Workspaces</Link>}</div></div></main>;
}
export function Empty({title,children,action}:{title:string;children?:ReactNode;action?:ReactNode}){return <div className="empty"><span aria-hidden="true" className="empty-symbol">◇</span><h3>{title}</h3>{children&&<p>{children}</p>}{action}</div>;}
export function Loading({label='Loading data'}:{label?:string}){return <div className="loading-state" role="status"><span className="spinner" aria-hidden="true"/>{label}</div>;}
export function time(value:string|null|undefined){if(!value)return '—';const d=new Date(value);return Number.isNaN(d.getTime())?'—':new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'medium',timeZone:'UTC'}).format(d)+' UTC';}
export function shortTime(value:string|null|undefined){if(!value)return '—';const d=new Date(value);return Number.isNaN(d.getTime())?'—':new Intl.DateTimeFormat('en-GB',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'UTC'}).format(d);}
export function duration(ms:number|null){if(ms==null)return '—';const secs=Math.floor(ms/1000);return Math.floor(secs/60)+'m '+(secs%60)+'s';}
export function Coverage({value}:{value:string}){if(['complete_within_window','complete_within_cap'].includes(value))return null;return <p className="coverage"><span aria-hidden="true">ⓘ</span> {value==='unknown'||value==='not_synced'?'Historical details are still being acquired.':value==='recent_refresh_bounded'?'Recent runs refreshed; older imported runs may be stale.':value==='partial_cap'?'Coverage limited to the configured import cap.':'Coverage: '+labelFor(value)}</p>;}
