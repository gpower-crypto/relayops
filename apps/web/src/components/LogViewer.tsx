import {startTransition,useLayoutEffect,useEffect,useMemo,useRef,useState,type FormEvent} from 'react';
import {useMutation,useQueries} from '@tanstack/react-query';
import {useVirtualizer} from '@tanstack/react-virtual';
import {useSearchParams} from 'react-router-dom';
import {LogManifest,LogLinesResponse,LogSearchResponse,type Job,type LogManifest as Manifest} from '../../../../packages/contracts/src/index.ts';
import {useScope,useScopedQuery} from '../lib/scope.tsx';
import {post,request,queryString,ApiError} from '../lib/api.ts';
import {Empty,ErrorNotice,Loading,labelFor} from './common.tsx';
const PAGE=200,ROW=25;
type Line={number:number;text:string};
function Highlight({text,term}:{text:string;term:string}){
  if(!term)return <>{text}</>;
  const lower=text.toLowerCase(),needle=term.toLowerCase(),pieces:React.ReactNode[]=[];let pos=0,next=lower.indexOf(needle);
  while(next>=0){pieces.push(text.slice(pos,next),<mark key={next}>{text.slice(next,next+needle.length)}</mark>);pos=next+needle.length;next=lower.indexOf(needle,pos);}
  pieces.push(text.slice(pos));return <>{pieces}</>;
}
function VirtualLines({endpoint,manifest,term,selected,onSelect}:{endpoint:string;manifest:Manifest;term:string;selected:number;onSelect:(n:number)=>void}){
  const scope=useScope(),parent=useRef<HTMLDivElement>(null);
  const virtual=useVirtualizer({count:manifest.lineCount,getScrollElement:()=>parent.current,estimateSize:()=>ROW,overscan:12});
  const items=virtual.getVirtualItems();
  const pages=[...new Set(items.map(i=>Math.floor(i.index/PAGE)*PAGE+1))];
  const queries=useQueries({queries:pages.map(start=>({queryKey:[...scope.prefix,'logLines',endpoint,manifest.revision,start,PAGE],queryFn:({signal}:{signal:AbortSignal})=>request(scope.api+endpoint+'/lines'+queryString({revision:manifest.revision,start,count:PAGE}),LogLinesResponse,{signal}),staleTime:Infinity,gcTime:60000,retry:false,refetchOnWindowFocus:false}))});
  const lines=new Map<number,Line>();for(const q of queries)for(const l of q.data?.lines??[])lines.set(l.number,l);
  useLayoutEffect(()=>{if(selected>0)virtual.scrollToIndex(selected-1,{align:'auto'});},[selected,virtual]);
  return <><div ref={parent} className="log-viewport" role="region" aria-label="Virtualized log lines" tabIndex={0} onKeyDown={e=>{if(e.target!==e.currentTarget)return;if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();onSelect(Math.max(1,Math.min(manifest.lineCount,selected+(e.key==='ArrowDown'?1:-1))));}}}>
    <div style={{height:virtual.getTotalSize(),position:'relative',minWidth:'100%'}}>{items.map(item=>{const n=item.index+1,l=lines.get(n);return <div key={n} data-log-line={n} className={'log-row '+(n===selected?'selected-line':'')} style={{position:'absolute',top:0,left:0,width:'100%',height:ROW,transform:'translateY('+item.start+'px)'}}><button type="button" tabIndex={-1} className="line-number" aria-label={'Select line '+n} onClick={()=>onSelect(n)}>{n}</button><code><Highlight text={l?.text??'Loading line…'} term={term}/></code></div>;})}</div>
  </div>{queries.some(q=>q.isError)&&<ErrorNotice error={queries.find(q=>q.isError)?.error} onRetry={()=>{for(const q of queries)if(q.isError)void q.refetch();}}/>}</>;
}
function PagedLines({endpoint,manifest,term,selected,onSelect}:{endpoint:string;manifest:Manifest;term:string;selected:number;onSelect:(n:number)=>void}){
  const start=Math.floor((selected-1)/100)*100+1;
  const q=useScopedQuery(['logLines',endpoint,manifest.revision,start,100],endpoint+'/lines'+queryString({revision:manifest.revision,start,count:100}),LogLinesResponse,{poll:false,gcTime:60000});
  return <><div className="log-viewport paged-log" role="region" aria-label="Accessible paged log lines" tabIndex={0}>{q.isPending?<Loading label="Loading lines"/>:q.isError?<ErrorNotice error={q.error} onRetry={()=>void q.refetch()}/>:<ol start={start}>{q.data?.lines.map(l=><li key={l.number} data-log-line={l.number} className={selected===l.number?'selected-line':''}><button className="line-number" aria-label={'Select line '+l.number} aria-pressed={selected===l.number} onClick={()=>onSelect(l.number)}>{l.number}</button><code><Highlight text={l.text} term={term}/></code></li>)}</ol>}</div><div className="pagination"><span>Lines {start}–{Math.min(start+99,manifest.lineCount)} of {manifest.lineCount.toLocaleString()}</span><div className="actions"><button className="button" disabled={start===1} onClick={()=>onSelect(Math.max(1,start-100))}>Previous page</button><button className="button" disabled={start+100>manifest.lineCount} onClick={()=>onSelect(start+100)}>Next page</button></div></div></>;
}
function ReadyLog({endpoint,manifest}:{endpoint:string;manifest:Manifest}){
  const scope=useScope(),[params,setParams]=useSearchParams();
  const requested=Number(params.get('line'));const initial=Math.max(1,Math.min(manifest.lineCount,Number.isSafeInteger(requested)?requested:1));
  const [selected,setSelected]=useState(initial),[input,setInput]=useState(''),[term,setTerm]=useState(''),[go,setGo]=useState(String(initial)),[paged,setPaged]=useState(()=>window.matchMedia('(max-width: 700px)').matches),[cursor,setCursor]=useState<{afterLine?:number;beforeLine?:number}>({}),[match,setMatch]=useState(0),[notice,setNotice]=useState(''),[expanded,setExpanded]=useState(false);
  const search=useScopedQuery(['logSearch',endpoint,manifest.revision,term,cursor],endpoint+'/search'+queryString({revision:manifest.revision,q:term,limit:100,...cursor}),LogSearchResponse,{enabled:!!term,poll:false,gcTime:60000});
  const selectedLine=useScopedQuery(['logLines',endpoint,manifest.revision,selected,1],endpoint+'/lines'+queryString({revision:manifest.revision,start:selected,count:1}),LogLinesResponse,{enabled:expanded,poll:false,gcTime:60000});
  const matches=search.data?.lines??[];
  const applied=useRef<string>('');
  function choose(n:number){const line=Math.max(1,Math.min(manifest.lineCount,n));setSelected(line);setGo(String(line));const next=new URLSearchParams(params);next.set('line',String(line));startTransition(()=>setParams(next,{replace:true}));}
  useEffect(()=>{if(!term||!search.data)return;const key=JSON.stringify([term,cursor,search.data.lines]);if(applied.current===key)return;applied.current=key;const i=cursor.beforeLine?Math.max(0,search.data.lines.length-1):0;setMatch(i);if(search.data.lines[i])choose(search.data.lines[i]);},[search.data,term,cursor]); // do not jump on unrelated updates
  function submit(e:FormEvent){e.preventDefault();setTerm(input.trim());setCursor({});setMatch(0);applied.current='';}
  function step(dir:number){const n=match+dir;if(n>=0&&n<matches.length){setMatch(n);choose(matches[n]);}else if(dir>0&&search.data?.nextAfterLine!=null)setCursor({afterLine:search.data.nextAfterLine});else if(dir<0&&search.data?.prevBeforeLine!=null)setCursor({beforeLine:search.data.prevBeforeLine});}
  async function copy(){try{const r=await request(scope.api+endpoint+'/lines'+queryString({revision:manifest.revision,start:selected,count:1}),LogLinesResponse);await navigator.clipboard.writeText(r.lines[0]?.text??'');setNotice('Copied line '+selected+'.');}catch(e){setNotice(e instanceof ApiError?e.message:'Copy unavailable. Use the expanded line text.');}}
  const count=useMemo(()=>search.data?.matchCount.toLocaleString()??'0',[search.data]);
  if(!manifest.lineCount)return <Empty title="Empty job log">The provider returned no retained lines.</Empty>;
  return <><div className="log-controls"><form className="log-search" onSubmit={submit}><label htmlFor="log-search">Search all retained lines</label><div className="actions"><input id="log-search" value={input} maxLength={128} onChange={e=>setInput(e.target.value)} placeholder="Literal, case-insensitive search"/><button className="button" type="submit">Search</button></div></form><form className="jump-form" onSubmit={e=>{e.preventDefault();const n=Number(go);if(Number.isInteger(n)&&n>0&&n<=manifest.lineCount)choose(n);}}><label htmlFor="jump-line">Go to line</label><div className="actions"><input id="jump-line" type="number" min={1} max={manifest.lineCount} value={go} onChange={e=>setGo(e.target.value)} required/><button className="button" type="submit">Go</button></div></form></div>
    <div className="log-toolbar"><div className="actions"><button className="button" disabled={search.isFetching||(!match&&search.data?.prevBeforeLine==null)} onClick={()=>step(-1)} aria-label="Previous match">↑</button><button className="button" disabled={search.isFetching||(!matches.length||match>=matches.length-1&&search.data?.nextAfterLine==null)} onClick={()=>step(1)} aria-label="Next match">↓</button><span className="muted small" aria-live="polite">{term?(search.isFetching?'Searching…':search.isError?'Search unavailable':count+(search.data?.countCapped?'+':'')+' matches'+(matches.length?' · line '+matches[match]:'')):'No active search'}</span></div><label className="check-label"><input type="checkbox" checked={paged} onChange={e=>setPaged(e.target.checked)}/> Accessible paged view</label></div>
    {search.isError&&<ErrorNotice error={search.error} onRetry={()=>void search.refetch()}/>}
    {paged?<PagedLines {...{endpoint,manifest,term,selected,onSelect:choose}}/>:<VirtualLines {...{endpoint,manifest,term,selected,onSelect:choose}}/>}
    <div className="log-toolbar"><span className="muted small">Selected line {selected.toLocaleString()} / {manifest.lineCount.toLocaleString()}</span><div className="actions"><button className="button subtle" onClick={()=>setExpanded(v=>!v)} aria-expanded={expanded}>{expanded?'Hide line':'Expand line'}</button><button className="button subtle" onClick={()=>void copy()}>Copy line</button></div></div>
    <span role="status" className="small">{notice}</span>{expanded&&<div className="expanded-line">{selectedLine.isPending?<Loading/>:selectedLine.isError?<ErrorNotice error={selectedLine.error}/>:<pre>{selectedLine.data?.lines[0]?.text}</pre>}</div>}</>;
}
export function LogViewer({runId,attempt,job,sourceUrl}:{runId:string;attempt:number;job:Job;sourceUrl:string}){
  const s=useScope(),endpoint='/runs/'+runId+'/attempts/'+attempt+'/jobs/'+job.jobId+'/log';
  const q=useScopedQuery(['logManifest',runId,attempt,job.jobId],endpoint,LogManifest,{poll:5000});
  const acquire=useMutation({mutationFn:()=>post(s.api+endpoint+'/acquire',LogManifest,s.session.csrfToken,{}),retry:false,onSettled:()=>{void q.refetch();s.invalidate();}});
  const started=useRef(false);
  useEffect(()=>{if(!started.current&&s.canMutate&&job.status==='completed'&&q.data?.state==='pending'){started.current=true;acquire.mutate();}},[s.canMutate,job.status,q.data?.state]); 
  const m=q.data;
  return <section className="panel log-panel"><div className="panel-heading log-heading"><div><span className="eyebrow">Attempt {attempt} / job</span><h2>{job.name}</h2><p>{m?.lineCount.toLocaleString()??'—'} retained lines · {m?labelFor(m.state):'Checking availability'}</p></div><a className="button" href={sourceUrl} target="_blank" rel="noreferrer">Provider ↗</a></div>
    {q.isPending?<Loading label="Checking log availability"/>:q.isError&&!m?<ErrorNotice error={q.error} onRetry={()=>void q.refetch()}/>:m&&(['ready','truncated'].includes(m.state)&&m.revision?<>{m.state==='truncated'&&<div className="notice notice-warning" role="status"><strong>Partial log retained</strong><span>{m.truncationReason??'Configured retention limit reached.'} Search covers retained lines only.</span></div>}<ReadyLog key={m.revision} manifest={m} endpoint={endpoint}/></>:<Empty title={m.state==='pending'?'Logs are being acquired':m.state==='expired'?'Retained log expired':m.state==='unavailable'?'Provider log unavailable':'Log acquisition failed'} action={job.status==='completed'&&['pending','error'].includes(m.state)?<button className="button" disabled={!s.canMutate||acquire.isPending} onClick={()=>acquire.mutate()}>{acquire.isPending?'Requesting…':'Acquire log'}</button>:undefined}>{job.status!=='completed'?'Logs are available after the job completes.':m.errorCode??'The worker obtains logs through the repository-scoped provider connection.'}</Empty>)}
    {acquire.isError&&<ErrorNotice error={acquire.error}/>}</section>;
}
