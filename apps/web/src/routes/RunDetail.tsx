import {useEffect} from 'react';
import {Link,useLocation,useParams,useSearchParams} from 'react-router-dom';
import {Id,RunDetailResponse,JobListResponse,type RunSummary,type Attempt,type Job} from '../../../../packages/contracts/src/index.ts';
import type {z} from 'zod';
import {useScope,useScopedQuery} from '../lib/scope.tsx';
import {Loading,ErrorNotice,Empty,Coverage,StatusLabel,time,duration} from '../components/common.tsx';
import {RecoverySection} from '../components/Recovery.tsx';
import {Timeline} from '../components/Timeline.tsx';
import {LogViewer} from '../components/LogViewer.tsx';
type Detail=z.infer<typeof RunDetailResponse>;
function AttemptWorkspace({run,attempt,selectedJob,onJob}:{run:RunSummary;attempt:Attempt;selectedJob:string|null;onJob:(id:string)=>void}){
  const q=useScopedQuery(['jobs',run.runId,attempt.attemptNo],'/runs/'+run.runId+'/attempts/'+attempt.attemptNo+'/jobs',JobListResponse,{poll:attempt.status==='completed'?undefined:5000});
  const jobs=q.data?.items??[];
  const job=selectedJob?jobs.find(j=>j.jobId===selectedJob):jobs.find(j=>j.conclusion==='failure')??jobs[0];
  function jobButton(j:Job){return <button className={'job-row '+(job?.jobId===j.jobId?'job-selected':'')} key={j.jobId} onClick={()=>onJob(j.jobId)} aria-pressed={job?.jobId===j.jobId}><div><strong>{j.name}</strong><span className="muted small">{j.steps.length} steps</span></div><StatusLabel status={j.status} conclusion={j.conclusion}/></button>;}
  return <div className="investigation-grid"><div className="investigation-side"><section className="panel jobs-panel"><div className="panel-heading"><h2>Jobs</h2><p>{q.data?jobs.length+' jobs · '+jobs.filter(j=>j.conclusion==='failure').length+' failed':'Attempt '+attempt.attemptNo}</p></div>{q.isPending?<Loading label="Loading attempt jobs"/>:q.isError&&!q.data?<ErrorNotice error={q.error} onRetry={()=>void q.refetch()}/>:<><Coverage value={q.data?.coverage??attempt.coverage}/>{jobs.length?<div className="job-list">{jobs.map(jobButton)}</div>:<Empty title="Jobs not available yet">The worker is acquiring this attempt's job details.</Empty>}</>}{job&&job.steps.length>0&&<div className="steps"><h3>Selected job steps</h3><ol>{job.steps.map(step=><li key={step.number}><StatusLabel status={step.status} conclusion={step.conclusion}/><span>{step.name}</span></li>)}</ol></div>}</section><Timeline runId={run.runId} attempt={attempt.attemptNo}/></div><div className="investigation-main">{job?<LogViewer key={attempt.attemptNo+':'+job.jobId} runId={run.runId} attempt={attempt.attemptNo} job={job} sourceUrl={run.sourceUrl}/>:<section className="panel"><Empty title={selectedJob?'Selected job unavailable':'Select a job'}>{selectedJob?'This job is not present in the selected attempt. Choose another job from the list.':'Job logs appear after job details are acquired.'}</Empty></section>}</div></div>;
}
function DetailContent({data}:{data:Detail}){
  const s=useScope(),[params,setParams]=useSearchParams(),location=useLocation();
  const selected=params.get('attempt'),attemptNo=selected?Number(selected):data.run.latestAttempt,attempt=data.attempts.find(a=>a.attemptNo===attemptNo);
  useEffect(()=>{if(!params.has('attempt')){const next=new URLSearchParams(params);next.set('attempt',String(data.run.latestAttempt));setParams(next,{replace:true});}},[params,setParams,data.run.latestAttempt]);
  const selectedJob=params.get('job');
  const returnTo=typeof location.state?.returnTo==='string'&&location.state.returnTo.startsWith(s.path+'/runs')?location.state.returnTo:s.path+'/runs';
  function selectAttempt(n:number){const next=new URLSearchParams(params);next.set('attempt',String(n));next.delete('job');next.delete('line');setParams(next);}
  function selectJob(id:string){const next=new URLSearchParams(params);next.set('attempt',String(attemptNo));next.set('job',id);next.delete('line');setParams(next);}
  useEffect(()=>{document.title=data.run.workflowName+' #'+data.run.runNumber+' · RelayOps';return()=>{document.title='RelayOps · Engineering operations';};},[data.run.workflowName,data.run.runNumber]);
  return <><nav className="breadcrumbs" aria-label="Breadcrumb"><Link to={returnTo}>Runs</Link><span aria-hidden="true">/</span><span>{data.run.workflowName} #{data.run.runNumber}</span></nav><div className="page-heading detail-heading"><div><div className="title-row"><h1>{data.run.workflowName} #{data.run.runNumber}</h1><StatusLabel status={data.run.status} conclusion={data.run.conclusion}/></div><p>{data.run.branch??'Unknown branch'} · <code>{data.run.headSha.slice(0,7)}</code> · {data.run.trigger}{data.run.actor?' by '+data.run.actor:''} · {duration(data.run.durationMs)}</p><p className="muted small">Last observed {time(data.run.observedAt)} · {data.run.freshness}</p></div><a className="button" href={data.run.sourceUrl} target="_blank" rel="noreferrer">View on GitHub ↗</a></div>{data.run.freshness!=='fresh'&&<div className="notice notice-warning" role="status"><strong>Provider state {data.run.freshness}</strong><span>Last observed state is shown. A new recovery requires fresh, consistent provider evidence.</span></div>}<div className="panel attempt-bar"><label htmlFor="attempt-picker">Attempt</label><select id="attempt-picker" value={attempt?String(attempt.attemptNo):''} onChange={e=>selectAttempt(Number(e.target.value))}>{!attempt&&<option value="">Unavailable attempt</option>}{data.attempts.map(a=><option key={a.attemptNo} value={a.attemptNo}>{a.attemptNo} · {a.conclusion??a.status}{a.attemptNo===data.run.latestAttempt?' (latest)':''}</option>)}</select><span className="muted">Latest observed attempt {data.run.latestAttempt}</span>{attempt&&attempt.attemptNo!==data.run.latestAttempt&&<button className="text-button" onClick={()=>selectAttempt(data.run.latestAttempt)}>View latest attempt →</button>}</div><RecoverySection key={data.run.runId} run={data.run} eligibility={data.eligibility} active={data.activeRecovery} latest={data.latestRecovery} selectedAttempt={attemptNo}/>{!attempt?<div className="panel"><Empty title="Attempt history unavailable">The selected attempt is not in the retained provider history.<button className="button" onClick={()=>selectAttempt(data.run.latestAttempt)}>View latest attempt</button></Empty></div>:<AttemptWorkspace key={attempt.attemptNo} run={data.run} attempt={attempt} selectedJob={selectedJob} onJob={selectJob}/>}</>;
}
export function RunDetail(){
  const parsed=Id.safeParse(useParams().runId),id=parsed.success?parsed.data:'0',s=useScope();
  const q=useScopedQuery(['run',id],'/runs/'+id,RunDetailResponse,{enabled:parsed.success,poll:s.stream==='live'?false:5000});
  if(!parsed.success)return <Empty title="Invalid run identifier"><Link to={s.path+'/runs'}>Back to runs</Link></Empty>;
  if(q.isPending)return <div className="panel"><Loading label="Loading execution history"/></div>;
  if(q.isError&&!q.data)return <><Link to={s.path+'/runs'}>← Back to runs</Link><ErrorNotice error={q.error} onRetry={()=>void q.refetch()}/></>;
  return q.data?<>{q.isError&&<ErrorNotice error={q.error} onRetry={()=>void q.refetch()}/>}<DetailContent data={q.data}/></>:null;
}
