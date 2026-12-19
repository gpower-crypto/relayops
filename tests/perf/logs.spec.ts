import {test,expect} from '@playwright/test';
import {writeFileSync} from 'node:fs';
import {cpus,platform,release,totalmem} from 'node:os';
import {performance} from 'node:perf_hooks';
import {createPool,one} from '../../packages/db/src/db.ts';
import {fixtureManifest} from '../../packages/contracts/src/fixtures.ts';
import {LogManifest,LogLinesResponse,LogSearchResponse,RunListResponse,JobListResponse} from '../../packages/contracts/src/index.ts';
import {signIn,scope,apiScope} from '../e2e/helpers.ts';
const p95=(x:number[])=>[...x].sort((a,b)=>a-b)[Math.max(0,Math.ceil(x.length*.95)-1)]??0;
test('500 runs / 100k retained lines — measured scoped API, cold browser and warm interaction',async({browser,page},info)=>{
  await signIn(page);
  const api=page.context().request;
  let cursor:string|undefined,runCount=0;
  for(let i=0;i<6;i++){const r=await api.get(apiScope+'/runs?status=all&limit=100'+(cursor?'&cursor='+encodeURIComponent(cursor):''));expect(r.ok()).toBeTruthy();const data=RunListResponse.parse(await r.json());runCount+=data.items.length;cursor=data.nextCursor??undefined;if(!cursor)break;}
  expect(runCount).toBe(500);
  await page.goto(scope+'/runs/81042?attempt=1');
  await expect(page.getByLabel('Search all retained lines')).toBeVisible();
  const jobs=JobListResponse.parse(await (await api.get(apiScope+'/runs/81042/attempts/1/jobs')).json());
  const job=jobs.items.find(x=>x.conclusion==='failure');expect(job).toBeTruthy();
  const path=apiScope+'/runs/81042/attempts/1/jobs/'+job!.jobId+'/log',m=LogManifest.parse(await (await api.get(path)).json());
  expect(m.lineCount).toBe(100000);expect(m.revision).toBeTruthy();
  // This is a populated-fixture steady-state benchmark. Do not stop the real
  // worker: wait for initial hydration to drain, then measure with normal sync
  // and recovery services still running. Initial-backfill contention evidence
  // is retained separately in docs/evidence/perf-startup-load.json.
  const db=createPool();
  let startupPending=0;
  const settlingStarted=performance.now();
  try{
    const pending=async()=>{const row=await one<{count:number}>(db,"SELECT count(*)::int count FROM work_items WHERE kind IN ('hydrate','sync') AND state IN ('pending','leased')");return row?.count??0;};
    startupPending=await pending();
    await expect.poll(pending,{timeout:240000,intervals:[1000,2000]}).toBe(0);
  }finally{await db.end();}
  const settledMs=performance.now()-settlingStarted;
  const urls={list:apiScope+'/runs?status=all&limit=50',lines:path+'/lines?revision='+m.revision+'&start=1&count=200',search:path+'/search?revision='+m.revision+'&q=ETIMEDOUT'};
  const measurements:Record<string,number[]>={list:[],lines:[],search:[],coldView:[],nextMatch:[],frame:[],mounted:[]};
  // Five fresh browser contexts, same already-populated database. Not cold DB or network-cache measurements.
  for(let i=0;i<5;i++){
    const ctx=await browser.newContext({baseURL:process.env.APP_ORIGIN??'http://localhost:3000',viewport:{width:1440,height:900},storageState:await page.context().storageState()});
    try{const p=await ctx.newPage(),start=performance.now();await p.goto(scope+'/runs/81042?attempt=1');await p.locator('[data-log-line="1"] code').filter({hasText:'[ci/fixture 000001]'}).waitFor({state:'visible',timeout:120000});measurements.coldView.push(performance.now()-start);}finally{await ctx.close();}
  }
  // Warm API samples include response consumption, same loopback runtime.
  for(let i=0;i<10;i++)for(const k of ['list','lines','search'] as const){const start=performance.now(),r=await api.get(urls[k]);expect(r.ok()).toBeTruthy();const data=await r.json();measurements[k].push(performance.now()-start);if(k==='lines')expect(LogLinesResponse.parse(data).lines.length).toBe(200);if(k==='search')expect(LogSearchResponse.parse(data).lines).toEqual([73421]);}
  await page.getByLabel('Search all retained lines').fill('registry timeout');await page.getByRole('button',{name:'Search',exact:true}).click();await expect(page.getByText(/matches.*line/)).toBeVisible();
  for(let i=0;i<10;i++){const prior=await page.getByRole('region',{name:'Virtualized log lines'}).locator('.selected-line').getAttribute('data-log-line');const start=performance.now();await page.getByRole('button',{name:'Next match'}).click();await expect(page.getByRole('region',{name:'Virtualized log lines'}).locator('.selected-line')).not.toHaveAttribute('data-log-line',prior??'');measurements.nextMatch.push(performance.now()-start);measurements.mounted.push(await page.locator('[data-log-line]').count());}
  const sample=await page.getByRole('region',{name:'Virtualized log lines'}).evaluate(async(el)=>{
    const frames:number[]=[],counts:number[]=[];el.scrollTop=0;let prev=performance.now();const start=prev;
    await new Promise<void>(resolve=>{const next=(now:number)=>{frames.push(now-prev);prev=now;counts.push(el.querySelectorAll('[data-log-line]').length);el.scrollTop+=350;if(now-start<5000)requestAnimationFrame(next);else resolve();};requestAnimationFrame(next);});
    return {frames:frames.slice(1),counts};
  });
  measurements.frame=sample.frames;measurements.mounted.push(...sample.counts);
  // Opt-in comparative baseline: identical retained API text in a separate nonvirtual DOM. Not a product route.
  let baseline:Record<string,number>|null=null;
  if(process.env.PERF_COMPARE_BASELINE==='1'){
    const lines:string[]=[];for(let start=1;start<=m.lineCount;start+=500){const r=await api.get(path+'/lines?revision='+m.revision+'&start='+start+'&count=500');expect(r.ok()).toBeTruthy();lines.push(...LogLinesResponse.parse(await r.json()).lines.map(l=>l.text));}
    const p=await browser.newPage();try{baseline=await p.evaluate(async(lines)=>{const start=performance.now(),root=document.createElement('div');root.style.cssText='height:660px;overflow:auto;font:12px monospace;white-space:pre';const fragment=document.createDocumentFragment();for(const text of lines){const row=document.createElement('div');row.textContent=text;fragment.append(row);}root.append(fragment);document.body.append(root);await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));return {mountAndPaintMs:performance.now()-start,mountedLines:root.childElementCount};},lines);}finally{await p.close();}
  }
  const median=(x:number[])=>{const a=[...x].sort((a,b)=>a-b);return a.length?(a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2:0;};
  const medians=Object.fromEntries(Object.entries(measurements).map(([k,v])=>[k,median(v)]));
  const summary={listP95Ms:p95(measurements.list),linesP95Ms:p95(measurements.lines),searchP95Ms:p95(measurements.search),coldViewP95Ms:p95(measurements.coldView),nextMatchP95Ms:p95(measurements.nextMatch),frameP95Ms:p95(measurements.frame),maxMounted:Math.max(...measurements.mounted)};
  const result={measuredAt:new Date().toISOString(),commit:process.env.RELAYOPS_COMMIT??'unspecified',environment:{os:platform()+' '+release(),cpu:cpus()[0]?.model,logicalCores:cpus().length,memoryBytes:totalmem(),node:process.version,browser:browser.version()},fixture:fixtureManifest(),retained:{revision:m.revision,lines:m.lineCount,runCount},method:'Populated fixture after initial hydration backlog drained; worker remains active. 5 fresh browser contexts; 10 warm loopback API samples per endpoint; 10 match jumps; five-second requestAnimationFrame scroll sampling; no cold DB claim',workload:{startupPending,settledMs,workerRunning:true},measurements,medians,summary,baseline,targets:{listP95Ms:300,linesP95Ms:500,searchP95Ms:1000,coldViewP95Ms:1500,nextMatchP95Ms:150,frameP95Ms:32,maxMounted:200}};
  console.log('RELAYOPS_BENCHMARK '+JSON.stringify(result));
  writeFileSync(info.outputPath('benchmark.json'),JSON.stringify(result,null,2));await info.attach('benchmark',{path:info.outputPath('benchmark.json'),contentType:'application/json'});
  expect.soft(summary.listP95Ms).toBeLessThan(300);expect.soft(summary.linesP95Ms).toBeLessThan(500);expect.soft(summary.searchP95Ms).toBeLessThan(1000);expect.soft(summary.coldViewP95Ms).toBeLessThan(1500);expect.soft(summary.nextMatchP95Ms).toBeLessThan(150);expect.soft(summary.frameP95Ms).toBeLessThan(32);expect.soft(summary.maxMounted).toBeLessThan(200);
});
