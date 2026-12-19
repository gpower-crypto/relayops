import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyObservation, eligibilityReason, observedRecovery, type Admission } from '../../packages/domain/src/policy.ts';
const state=(status:string,conclusion:string|null,providerUpdatedAt:string,source='webhook')=>({status,conclusion,providerUpdatedAt,source});
const early='2026-12-19T09:12:00Z',late='2026-12-19T09:14:00Z';
test('terminal and stale observations do not regress; contradiction needs readback',()=>{
  const failed=state('completed','failure',late);
  assert.equal(classifyObservation(failed,state('in_progress',null,early)),'ignore_stale');
  assert.equal(classifyObservation(failed,state('in_progress',null,late)),'ignore_stale');
  assert.equal(classifyObservation(failed,failed),'duplicate');
  assert.equal(classifyObservation(failed,state('completed','success',late)),'conflict');
  assert.equal(classifyObservation(failed,state('completed','success',late,'readback')),'correct');
  assert.equal(classifyObservation(failed,state('completed','success',early,'readback')),'ignore_stale');
  assert.equal(classifyObservation(state('queued',null,early),failed),'advance');
});
test('eligibility rejects scope, conflicts, stale versions, nonfailure and limits',()=>{
  const base:Admission={role:'operator',scopeFresh:true,providerFresh:true,conflict:false,allowlisted:true,status:'completed',conclusion:'failure',createdAt:early,attempt:1,activeRecovery:false,dispatched:false,version:'12',expectedVersion:'12',expectedAttempt:1,now:Date.parse(late),writesEnabled:true};
  assert.equal(eligibilityReason(base),'eligible');
  const cases:[Partial<Admission>,string][]=[[{role:'viewer'},'action_forbidden'],[{writesEnabled:false},'writes_disabled'],[{scopeFresh:false},'scope_unverified'],[{providerFresh:false},'scope_unverified'],[{conflict:true},'observation_conflict'],[{activeRecovery:true},'recovery_active'],[{dispatched:true},'source_attempt_dispatched'],[{allowlisted:false},'workflow_not_allowlisted'],[{expectedVersion:'11'},'stale_run'],[{expectedAttempt:2},'stale_run'],[{conclusion:'cancelled'},'not_failed'],[{createdAt:'2026-10-01T00:00:00Z'},'run_age_limit'],[{attempt:51,expectedAttempt:51},'attempt_limit']];
  for(const [change,reason] of cases)assert.equal(eligibilityReason({...base,...change}),reason);
});
test('uncertainty cannot resolve on unchanged attempt or while original dispatch is outstanding',()=>{
  const r={state:'uncertain',sourceAttempt:1,dispatchStartedAt:early,observedAttempt:null};
  assert.equal(observedRecovery(r,1,'completed','failure'),null);
  assert.equal(observedRecovery({...r,dispatchStartedAt:null},2,'completed','success'),null);
  assert.deepEqual(observedRecovery({...r,state:'dispatching'},2,'completed','success'),{state:'dispatching',observedAttempt:2});
  assert.deepEqual(observedRecovery(r,2,'in_progress',null),{state:'observing',observedAttempt:2});
  assert.deepEqual(observedRecovery({...r,observedAttempt:2,state:'blocked_unknown'},2,'completed','failure'),{state:'resolved_failure',observedAttempt:2});
  assert.equal(observedRecovery({...r,observedAttempt:2},3,'completed','success'),null);
  assert.deepEqual(observedRecovery(r,2,'completed','unknown'),{state:'observing',observedAttempt:2});
});
