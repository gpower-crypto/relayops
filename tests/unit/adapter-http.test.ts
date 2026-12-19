import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {GitHubAdapter,ProviderError} from '../../packages/github/src/adapter.ts';
import {createSimulator} from '../provider/simulator.ts';
const scope={installationId:'101',repoId:'501'},name='example/acme-web',runId='81042';
async function setup(){const sim=createSimulator({appJwt:'fixture-app-jwt'});sim.server.listen(0,'127.0.0.1');await once(sim.server,'listening');const addr=sim.server.address();if(!addr||typeof addr==='string')throw new Error('no port');const adapter=new GitHubAdapter({mode:'local-simulated',baseUrl:'http://127.0.0.1:'+addr.port,appJwt:async()=> 'fixture-app-jwt',timeoutMs:2000});return {sim,adapter,close:async()=>{sim.server.closeAllConnections();sim.server.close();await once(sim.server,'close');}};}
test('actual HTTP token scope, run identity, job list and separate read/write credentials',async()=>{
  const {sim,adapter,close}=await setup();try{
    const repo=await adapter.validateRepository(scope);assert.equal(repo.fullName,name);
    const run=await adapter.getRun(scope,name,runId);assert.equal(run.id,runId);assert.equal(run.run_attempt,1);
    assert.equal((await adapter.listAttemptJobs(scope,name,runId,1)).jobs.length,3);
    await assert.rejects(adapter.getRun({installationId:'102',repoId:'502'},name,runId),ProviderError);
    const read=await adapter.issueRepoToken(scope,'read');await assert.rejects(adapter.rerunFailedJobsOnce(scope,name,runId,read),/token_scope_mismatch/);
    const write=await adapter.issueRepoToken(scope,'write',true);assert.deepEqual(await adapter.rerunFailedJobsOnce(scope,name,runId,write),{kind:'accepted'});
    assert.equal(sim.ledger.length,1);assert.equal(sim.ledger[0].sourceAttempt,1);
    const next=await adapter.getRun(scope,name,runId);assert.equal(next.run_attempt,2);assert.equal(next.conclusion,null);
    assert.ok(sim.tokenRequests.some(x=>x.access==='read')&&sim.tokenRequests.some(x=>x.access==='write'));
  }finally{await close();}
});
test('lost acknowledgement after side effect remains ambiguous; read-back observes attempt without a second POST',async()=>{
  const {sim,adapter,close}=await setup();try{
    sim.setFault('501','timeout_after_effect');const write=await adapter.issueRepoToken(scope,'write',true);
    const result=await adapter.rerunFailedJobsOnce(scope,name,runId,write);assert.equal(result.kind,'ambiguous');assert.equal(sim.ledger.length,1);
    const seen=await adapter.getRun(scope,name,runId);assert.equal(seen.run_attempt,2);
    for(let i=0;i<4;i++)await adapter.getRun(scope,name,runId);
    assert.equal((await adapter.getRun(scope,name,runId)).conclusion,'success');assert.equal(sim.ledger.length,1);
  }finally{await close();}
});
test('lost acknowledgement without effect or provider rejection cannot imply another mutation is safe',async()=>{
  for(const fault of ['timeout_no_effect','rejected_403','server_error','rate_limited'] as const){const {sim,adapter,close}=await setup();try{sim.setFault('501',fault);const write=await adapter.issueRepoToken(scope,'write',true);const result=await adapter.rerunFailedJobsOnce(scope,name,runId,write);assert.equal(result.kind,'ambiguous');if(fault==='rate_limited')assert.equal(result.retryAfter,60);assert.equal((await adapter.getRun(scope,name,runId)).run_attempt,1);assert.equal(sim.ledger.length,1);}finally{await close();}}
});
test('log redirect strips authorization; foreign or chained redirects are denied; revocation invalidates read',async()=>{
  const {sim,adapter,close}=await setup();try{
    const log=await adapter.downloadJobLog(scope,name,'81042011');assert.match(log.bytes.toString(),/registry timeout/);assert.deepEqual(sim.logRequests,[{authorization:null}]);
    sim.setLogRedirect('501','denied');await assert.rejects(adapter.downloadJobLog(scope,name,'81042011'),/log_redirect_denied/);
    sim.setLogRedirect('501','second_redirect');await assert.rejects(adapter.downloadJobLog(scope,name,'81042011'),ProviderError);
    sim.revoke('501');await assert.rejects(adapter.getRun(scope,name,runId),/provider_forbidden/);
    assert.throws(()=>new GitHubAdapter({mode:'github',baseUrl:'http://localhost:4100',appJwt:async()=>''}),/provider_override_forbidden/);
  }finally{await close();}
});
